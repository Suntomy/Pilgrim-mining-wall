require("dotenv").config();
const mongoose = require("mongoose");
const { Pool } = require("pg");

// ============================================================================
// MONGODB SCHEMA & MODEL
// ============================================================================
const walletSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true, index: true },
    evm: {
        address: { type: String, required: true, index: true },
        encryptedPrivateKey: { type: String, required: true }
    },
    tron: {
        address: { type: String, required: true, index: true },
        encryptedPrivateKey: { type: String, required: true }
    },
    solana: {
        address: { type: String, required: true, index: true },
        encryptedPrivateKey: { type: String, required: true }
    },
    createdAt: { type: Date, default: Date.now }
});

const depositLogSchema = new mongoose.Schema({
    txHash: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    chain: { type: String, required: true },
    asset: { type: String, required: true },
    amount: { type: String, required: true },
    swept: { type: Boolean, default: false },
    sweepTxHash: { type: String, default: null },
    createdAt: { type: Date, default: Date.now }
});

const MongoWallet = mongoose.model("Wallet", walletSchema);
const MongoDepositLog = mongoose.model("DepositLog", depositLogSchema);

// ============================================================================
// POSTGRESQL POOL & TABLE INITIALIZATION
// ============================================================================
let pgPool = null;

async function initDatabase() {
    if (process.env.DB_TYPE === "postgres") {
        pgPool = new Pool({ connectionString: process.env.POSTGRES_URI });
        await pgPool.query(`
            CREATE TABLE IF NOT EXISTS user_wallets (
                user_id VARCHAR(128) PRIMARY KEY,
                evm_address VARCHAR(64) NOT NULL,
                evm_encrypted_key TEXT NOT NULL,
                tron_address VARCHAR(64) NOT NULL,
                tron_encrypted_key TEXT NOT NULL,
                solana_address VARCHAR(64) NOT NULL,
                solana_encrypted_key TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS deposit_logs (
                tx_hash VARCHAR(128) PRIMARY KEY,
                user_id VARCHAR(128) NOT NULL,
                chain VARCHAR(32) NOT NULL,
                asset VARCHAR(32) NOT NULL,
                amount VARCHAR(64) NOT NULL,
                swept BOOLEAN DEFAULT FALSE,
                sweep_tx_hash VARCHAR(128),
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);
        console.log("Connected to PostgreSQL");
    } else {
        await mongoose.connect(process.env.MONGO_URI);
        console.log("Connected to MongoDB");
    }
}

async function saveUserWallets(userId, wallets) {
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `INSERT INTO user_wallets 
            (user_id, evm_address, evm_encrypted_key, tron_address, tron_encrypted_key, solana_address, solana_encrypted_key)
            VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
                userId,
                wallets.evm.address,
                wallets.evm.encryptedPrivateKey,
                wallets.tron.address,
                wallets.tron.encryptedPrivateKey,
                wallets.solana.address,
                wallets.solana.encryptedPrivateKey
            ]
        );
        return wallets;
    } else {
        return await MongoWallet.create({ userId, ...wallets });
    }
}

async function getUserWallets(userId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query("SELECT * FROM user_wallets WHERE user_id = $1", [userId]);
        if (res.rows.length === 0) return null;
        const row = res.rows[0];
        return {
            userId: row.user_id,
            evm: { address: row.evm_address, encryptedPrivateKey: row.evm_encrypted_key },
            tron: { address: row.tron_address, encryptedPrivateKey: row.tron_encrypted_key },
            solana: { address: row.solana_address, encryptedPrivateKey: row.solana_encrypted_key }
        };
    } else {
        return await MongoWallet.findOne({ userId }).lean();
    }
}

async function getAllWallets() {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query("SELECT * FROM user_wallets");
        return res.rows.map((row) => ({
            userId: row.user_id,
            evm: { address: row.evm_address, encryptedPrivateKey: row.evm_encrypted_key },
            tron: { address: row.tron_address, encryptedPrivateKey: row.tron_encrypted_key },
            solana: { address: row.solana_address, encryptedPrivateKey: row.solana_encrypted_key }
        }));
    } else {
        return await MongoWallet.find({}).lean();
    }
}

async function recordDeposit(txHash, userId, chain, asset, amount) {
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `INSERT INTO deposit_logs (tx_hash, user_id, chain, asset, amount)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tx_hash) DO NOTHING`,
            [txHash, userId, chain, asset, amount]
        );
    } else {
        await MongoDepositLog.updateOne(
            { txHash },
            { $setOnInsert: { txHash, userId, chain, asset, amount } },
            { upsert: true }
        );
    }
}

async function markDepositSwept(txHash, sweepTxHash) {
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            "UPDATE deposit_logs SET swept = TRUE, sweep_tx_hash = $1 WHERE tx_hash = $2",
            [sweepTxHash, txHash]
        );
    } else {
        await MongoDepositLog.updateOne({ txHash }, { $set: { swept: true, sweepTxHash } });
    }
}

module.exports = {
    initDatabase,
    saveUserWallets,
    getUserWallets,
    getAllWallets,
    recordDeposit,
    markDepositSwept
};

{
    require("dotenv").config();
const crypto = require("crypto");
const bs58 = require("bs58").default || require("bs58");

const {
    Wallet,
    JsonRpcProvider,
    Contract,
    parseEther,
    formatEther,
    parseUnits,
    formatUnits
} = require("ethers");

const { TronWeb } = require("tronweb");

const {
    Connection,
    Keypair,
    PublicKey,
    SystemProgram,
    Transaction,
    sendAndConfirmTransaction,
    LAMPORTS_PER_SOL
} = require("@solana/web3.js");

const {
    getOrCreateAssociatedTokenAccount,
    transfer: transferSplToken,
    getMint
} = require("@solana/spl-token");

const ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET;

const EVM_NETWORKS = {
    ethereum: { rpc: process.env.ETH_RPC_URL || "https://llamarpc.com", symbol: "ETH" },
    bsc: { rpc: process.env.BSC_RPC_URL || "https://binance.org", symbol: "BNB" },
    polygon: { rpc: process.env.POLYGON_RPC_URL || "https://polygon-rpc.com", symbol: "POL" },
    base: { rpc: process.env.BASE_RPC_URL || "https://base.org", symbol: "ETH" }
};

const TRON_RPC = process.env.TRON_RPC_URL || "https://trongrid.io";
const TRON_API_KEY = process.env.TRON_API_KEY || "";
const SOLANA_RPC = process.env.SOLANA_RPC_URL || "https://solana.com";

const ERC20_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function transfer(address to, uint256 amount) returns (bool)",
    "event Transfer(address indexed from, address indexed to, uint256 value)"
];

// ============================================================================
// 1. AES-256-GCM KEY ENCRYPTION / DECRYPTION
// ============================================================================

function encryptPrivateKey(privateKey) {
    if (!ENCRYPTION_SECRET || ENCRYPTION_SECRET.length !== 64) {
        throw new Error("ENCRYPTION_SECRET must be a 64-character hex string");
    }
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(ENCRYPTION_SECRET, "hex"), iv);
    let encrypted = cipher.update(privateKey, "utf8", "hex");
    encrypted += cipher.final("hex");
    const authTag = cipher.getAuthTag().toString("hex");
    return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

function decryptPrivateKey(encryptedData) {
    if (!ENCRYPTION_SECRET || ENCRYPTION_SECRET.length !== 64) {
        throw new Error("ENCRYPTION_SECRET must be a 64-character hex string");
    }
    const [ivHex, authTagHex, encryptedHex] = encryptedData.split(":");
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        Buffer.from(ENCRYPTION_SECRET, "hex"),
        Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
    let decrypted = decipher.update(encryptedHex, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
}

// ============================================================================
// 2. MULTI-CHAIN WALLET GENERATION
// ============================================================================

async function createAllWallets() {
    const evmWallet = Wallet.createRandom();

    const tronWeb = new TronWeb({ fullHost: TRON_RPC });
    const tronAccount = await tronWeb.createAccount();

    const solKeypair = Keypair.generate();
    const solPrivateKeyBase58 = bs58.encode(solKeypair.secretKey);

    return {
        evm: {
            address: evmWallet.address,
            encryptedPrivateKey: encryptPrivateKey(evmWallet.privateKey)
        },
        tron: {
            address: tronAccount.address.base58,
            encryptedPrivateKey: encryptPrivateKey(tronAccount.privateKey)
        },
        solana: {
            address: solKeypair.publicKey.toBase58(),
            encryptedPrivateKey: encryptPrivateKey(solPrivateKeyBase58)
        }
    };
}

// ============================================================================
// 3. EVM BALANCES, TRANSFERS & SWEEPING
// ============================================================================

function getEvmProvider(network = "ethereum") {
    const net = EVM_NETWORKS[network.toLowerCase()];
    if (!net) throw new Error(`Unsupported EVM network: ${network}`);
    return new JsonRpcProvider(net.rpc);
}

async function getEvmNativeBalance(address, network = "ethereum") {
    const provider = getEvmProvider(network);
    const balanceWei = await provider.getBalance(address);
    return { balance: formatEther(balanceWei), symbol: EVM_NETWORKS[network.toLowerCase()].symbol };
}

async function getEvmTokenBalance(address, tokenAddress, network = "ethereum") {
    const provider = getEvmProvider(network);
    const contract = new Contract(tokenAddress, ERC20_ABI, provider);
    const [rawBalance, decimals, symbol] = await Promise.all([
        contract.balanceOf(address),
        contract.decimals(),
        contract.symbol()
    ]);
    return { balance: formatUnits(rawBalance, decimals), symbol };
}

async function sendEvmNativeCoin(encryptedPrivateKey, toAddress, amount, network = "ethereum") {
    const wallet = new Wallet(decryptPrivateKey(encryptedPrivateKey), getEvmProvider(network));
    const tx = await wallet.sendTransaction({
        to: toAddress,
        value: parseEther(amount.toString())
    });
    return await tx.wait();
}

async function sendEvmToken(encryptedPrivateKey, tokenAddress, toAddress, amount, network = "ethereum") {
    const wallet = new Wallet(decryptPrivateKey(encryptedPrivateKey), getEvmProvider(network));
    const contract = new Contract(tokenAddress, ERC20_ABI, wallet);
    const decimals = await contract.decimals();
    const tx = await contract.transfer(toAddress, parseUnits(amount.toString(), decimals));
    return await tx.wait();
}

/**
 * Sweep 100% of Native Coin (ETH/BNB/POL) minus exact gas cost to Master Wallet
 */
async function sweepEvmNative(userEncryptedKey, masterAddress, network = "ethereum") {
    const provider = getEvmProvider(network);
    const wallet = new Wallet(decryptPrivateKey(userEncryptedKey), provider);

    const balanceWei = await provider.getBalance(wallet.address);
    if (balanceWei === 0n) throw new Error("Zero native balance to sweep");

    const feeData = await provider.getFeeData();
    const gasPrice = feeData.gasPrice || parseUnits("20", "gwei");
    const gasLimit = 21000n;
    const totalGasCost = gasPrice * gasLimit;

    if (balanceWei <= totalGasCost) {
        throw new Error("Balance too low to cover gas fee");
    }

    const sweepAmount = balanceWei - totalGasCost;
    const tx = await wallet.sendTransaction({
        to: masterAddress,
        value: sweepAmount,
        gasLimit,
        gasPrice
    });
    return await tx.wait();
}

/**
 * Sweep 100% of ERC-20 / BEP-20 Token to Master Wallet (Auto-funds gas from Gas Tank if needed)
 */
async function sweepEvmToken(userEncryptedKey, tokenAddress, masterAddress, network = "ethereum") {
    const provider = getEvmProvider(network);
    const userWallet = new Wallet(decryptPrivateKey(userEncryptedKey), provider);
    const contract = new Contract(tokenAddress, ERC20_ABI, userWallet);

    const tokenBalance = await contract.balanceOf(userWallet.address);
    if (tokenBalance === 0n) throw new Error("Zero token balance to sweep");

    // Estimate gas required for ERC-20 transfer
    const feeData = await provider.getFeeData();
    const gasPrice = feeData.gasPrice || parseUnits("20", "gwei");
    const estimatedGas = await contract.transfer.estimateGas(masterAddress, tokenBalance);
    const requiredGasWei = (estimatedGas * 120n / 100n) * gasPrice; // 20% safety buffer

    const currentNativeWei = await provider.getBalance(userWallet.address);

    // If user wallet lacks native gas coin, send exact gas from Gas Tank
    if (currentNativeWei < requiredGasWei) {
        if (!process.env.GAS_TANK_EVM_ENCRYPTED_KEY) {
            throw new Error("Insufficient gas in user wallet and GAS_TANK_EVM_ENCRYPTED_KEY not set");
        }
        const gasTank = new Wallet(decryptPrivateKey(process.env.GAS_TANK_EVM_ENCRYPTED_KEY), provider);
        const topUpWei = requiredGasWei - currentNativeWei;
        const gasTx = await gasTank.sendTransaction({ to: userWallet.address, value: topUpWei });
        await gasTx.wait();
    }

    const sweepTx = await contract.transfer(masterAddress, tokenBalance);
    return await sweepTx.wait();
}

// ============================================================================
// 4. TRON BALANCES, TRANSFERS & SWEEPING (TRX & TRC-20)
// ============================================================================

function getTronClient(privateKey = null) {
    const config = {
        fullHost: TRON_RPC,
        headers: TRON_API_KEY ? { "TRON-PRO-API-KEY": TRON_API_KEY } : {}
    };
    if (privateKey) config.privateKey = privateKey;
    return new TronWeb(config);
}

async function getTronBalances(address, trc20Address = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t") {
    const tronWeb = getTronClient();
    tronWeb.setAddress(address);

    const trxSun = await tronWeb.trx.getBalance(address);
    const contract = await tronWeb.contract().at(trc20Address);
    const rawToken = await contract.balanceOf(address).call();
    const decimals = Number(await contract.decimals().call());

    return {
        trx: (trxSun / 1e6).toString(),
        token: (Number(rawToken) / Math.pow(10, decimals)).toString()
    };
}

async function sendTrx(encryptedPrivateKey, toAddress, amountInTrx) {
    const tronWeb = getTronClient(decryptPrivateKey(encryptedPrivateKey));
    return await tronWeb.trx.sendTransaction(toAddress, Math.round(Number(amountInTrx) * 1e6));
}

async function sendTrc20Token(encryptedPrivateKey, tokenAddress, toAddress, amount) {

}
{
    -

### 5. REST API & Automated Deposit Watcher (`server.js`)

```javascript
require("dotenv").config();
const express = require("express");
const db = require("./db");
const walletService = require("./walletService");

const app = express();
app.use(express.json());

// ============================================================================
// API ROUTES
// ============================================================================

/**
 * 1. Create or retrieve multi-chain deposit addresses for a user
 * POST /api/wallets/create { "userId": "user_123" }
 */
app.post("/api/wallets/create", async (req, res) => {
    try {
        const { userId } = req.body;
        if (!userId) return res.status(400).json({ error: "userId is required" });

        let existing = await db.getUserWallets(userId);
        if (existing) {
            return res.json({
                userId,
                addresses: {
                    evm: existing.evm.address,
                    tron: existing.tron.address,
                    solana: existing.solana.address
                }
            });
        }

        const generated = await walletService.createAllWallets();
        await db.saveUserWallets(userId, generated);

        res.json({
            userId,
            addresses: {
                evm: generated.evm.address,
                tron: generated.tron.address,
                solana: generated.solana.address
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 2. Check all balances for a user
 * GET /api/wallets/:userId/balances
 */
app.get("/api/wallets/:userId/balances", async (req, res) => {
    try {
        const user = await db.getUserWallets(req.params.userId);
        if (!user) return res.status(404).json({ error: "User wallet not found" });

        const [ethBal, bscBal, tronBal, solBal] = await Promise.all([
            walletService.getEvmNativeBalance(user.evm.address, "ethereum"),
            walletService.getEvmNativeBalance(user.evm.address, "bsc"),
            walletService.getTronBalances(user.tron.address),
            walletService.getSolanaNativeBalance(user.solana.address)
        ]);

        res.json({
            userId: req.params.userId,
            balances: {
                ethereum: ethBal,
                bsc: bscBal,
                tron: tronBal,
                solana: { balance: solBal, symbol: "SOL" }
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 3. Send withdrawal from a user's wallet
 * POST /api/wallets/send
 */
app.post("/api/wallets/send", async (req, res) => {
    try {
        const { userId, chain, assetType, tokenAddress, toAddress, amount } = req.body;
        const user = await db.getUserWallets(userId);
        if (!user) return res.status(404).json({ error: "User wallet not found" });

        let receipt;
        if (["ethereum", "bsc", "polygon", "base"].includes(chain)) {
            receipt = assetType === "token"
                ? await walletService.sendEvmToken(user.evm.encryptedPrivateKey, tokenAddress, toAddress, amount, chain)
                : await walletService.sendEvmNativeCoin(user.evm.encryptedPrivateKey, toAddress, amount, chain);
        } else if (chain === "tron") {
            receipt = assetType === "token"
                ? await walletService.sendTrc20Token(user.tron.encryptedPrivateKey, tokenAddress, toAddress, amount)
                : await walletService.sendTrx(user.tron.encryptedPrivateKey, toAddress, amount);
        } else if (chain === "solana") {
            receipt = assetType === "token"
                ? await walletService.sendSolanaSplToken(user.solana.encryptedPrivateKey, tokenAddress, toAddress, amount)
                : await walletService.sendSol(user.solana.encryptedPrivateKey, toAddress, amount);
        } else {
            return res.status(400).json({ error: "Unsupported chain" });
        }

        res.json({ success: true, receipt });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 4. Manually trigger a sweep for a user's funds to Master Wallet
 * POST /api/wallets/sweep
 */
app.post("/api/wallets/sweep", async (req, res) => {
    try {
        const { userId, chain, assetType, tokenAddress } = req.body;
        const user = await db.getUserWallets(userId);
        if (!user) return res.status(404).json({ error: "User wallet not found" });

        let receipt;
        if (["ethereum", "bsc", "polygon", "base"].includes(chain)) {
            receipt = assetType === "token"
                ? await walletService.sweepEvmToken(user.evm.encryptedPrivateKey, tokenAddress, process.env.MASTER_EVM_ADDRESS, chain)
                : await walletService.sweepEvmNative(user.evm.encryptedPrivateKey, process.env.MASTER_EVM_ADDRESS, chain);
        } else if (chain === "tron") {
            receipt = await walletService.sweepTrc20Token(user.tron.encryptedPrivateKey, tokenAddress, process.env.MASTER_TRON_ADDRESS);
        } else if (chain === "solana") {
            receipt = assetType === "token"
                ? await walletService.sweepSolanaSplToken(user.solana.encryptedPrivateKey, tokenAddress, process.env.MASTER_SOLANA_ADDRESS)
                : await walletService.sweepSol(user.solana.encryptedPrivateKey, process.env.MASTER_SOLANA_ADDRESS);
        }

        res.json({ success: true, sweepReceipt: receipt });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================================
// BACKGROUND DEPOSIT MONITOR & AUTO-SWEEPER WORKER
// ============================================================================

const USDT_CONTRACTS = {
    bsc: "0x55d398326f99059fF775485246999027B3197955",
    polygon: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
    tron: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
};

async function runDepositSweepWorker() {
    try {
        const users = await db.getAllWallets();
        for (const user of users) {
            // Check & Auto-Sweep BSC USDT
            const bscUsdt = await walletService.getEvmTokenBalance(user.evm.address, USDT_CONTRACTS.bsc, "bsc");
            if (parseFloat(bscUsdt.balance) >= 5) { // Minimum $5 threshold before sweeping
                console.log(`[Deposit Detected] ${bscUsdt.balance} BSC-USDT for user ${user.userId}`);
                const tx = await walletService.sweepEvmToken(
                    user.evm.encryptedPrivateKey,
                    USDT_CONTRACTS.bsc,
                    process.env.MASTER_EVM_ADDRESS,
                    "bsc"
                );
                await db.recordDeposit(tx.hash, user.userId, "bsc", "USDT", bscUsdt.balance);
                await db.markDepositSwept(tx.hash, tx.hash);
                console.log(`[Swept] BSC-USDT moved to Master Wallet: ${tx.hash}`);
            }

            // Check & Auto-Sweep Tron TRC-20 USDT
            const tronBal = await walletService.getTronBalances(user.tron.address, USDT_CONTRACTS.tron);
            if (parseFloat(tronBal.token) >= 5) {
                console.log(`[Deposit Detected] ${tronBal.token} TRC20-USDT for user ${user.userId}`);
                const txId = await walletService.sweepTrc20Token(
                    user.tron.encryptedPrivateKey,
                    USDT_CONTRACTS.tron,
                    process.env.MASTER_TRON_ADDRESS
                );
                await db.recordDeposit(txId, user.userId, "tron", "USDT", tronBal.token);
                await db.markDepositSwept(txId, txId);
                console.log(`[Swept] TRC20-USDT moved to Master Wallet: ${txId}`);
            }
        }
    } catch (err) {
        console.error("Worker error:", err.message);
    }
}

// ============================================================================
// SERVER BOOTSTRAP
// ============================================================================

async function start() {
    await db.initDatabase();

    // Poll user wallets every 60 seconds for incoming USDT deposits >= $5
    setInterval(runDepositSweepWorker, 60000);

    const port = process.env.PORT || 3000;
    app.listen(port, () => {
        console.log(`Crypto Wallet & Sweeper API running on port ${port}`);
    });
}

start();
}
{
    PORT=3000

# 1. Encryption Secret (Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
ENCRYPTION_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

# 2. Database Connection (Choose MongoDB or PostgreSQL)
DB_TYPE=mongodb
MONGO_URI=mongodb://127.0.0.1:27017/crypto_wallet_db
POSTGRES_URI=postgresql://user:password@localhost:5432/crypto_wallet_db

# 3. Master Cold/Treasury Wallet Addresses (Where user deposits get swept)
MASTER_EVM_ADDRESS=0xYourMasterEvmWalletAddressHere
MASTER_TRON_ADDRESS=TYourMasterTronWalletAddressHere
MASTER_SOLANA_ADDRESS=YourMasterSolanaWalletAddressHere

# 4. Gas Tank Private Keys (Encrypted via encryptPrivateKey() - Used to fund gas for token sweeps)
GAS_TANK_EVM_ENCRYPTED_KEY=iv:authTag:encryptedHex
GAS_TANK_TRON_ENCRYPTED_KEY=iv:authTag:encryptedHex
GAS_TANK_SOLANA_ENCRYPTED_KEY=iv:authTag:encryptedHex

# 5. Blockchain RPC URLs (Use Alchemy, Infura, QuickNode, or Helius in production)
ETH_RPC_URL=https://llamarpc.com
BSC_RPC_URL=https://binance.org
POLYGON_RPC_URL=https://polygon-rpc.com
BASE_RPC_URL=https://base.org
TRON_RPC_URL=https://trongrid.io
TRON_API_KEY=your_trongrid_api_key
SOLANA_RPC_URL=https://solana.com
}
{
    require("dotenv").config();
const crypto = require("crypto");
const bs58 = require("bs58").default || require("bs58");

// EVM (Ethereum, BSC, Polygon, Base)
const {
    Wallet,
    JsonRpcProvider,
    Contract,
    parseEther,
    formatEther,
    parseUnits,
    formatUnits
} = require("ethers");

// Tron (TRX & TRC-20)
const { TronWeb } = require("tronweb");

// Solana (SOL & SPL Tokens)
const {
    Connection,
    Keypair,
    PublicKey,
    SystemProgram,
    Transaction,
    sendAndConfirmTransaction,
    LAMPORTS_PER_SOL
} = require("@solana/web3.js");
const {
    getOrCreateAssociatedTokenAccount,
    transfer: transferSplToken,
    getAccount,
    getMint
} = require("@solana/spl-token");

// ============================================================================
// CONFIGURATION & NETWORKS
// ============================================================================

// 32-byte (64 hex chars) secret key stored in your .env file for encrypting private keys
// Generate one via: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
const ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET;

const EVM_NETWORKS = {
    ethereum: {
        rpc: process.env.ETH_RPC_URL || "https://llamarpc.com",
        wss: process.env.ETH_WSS_URL || null, // Needed for real-time event listeners
        symbol: "ETH"
    },
    bsc: {
        rpc: process.env.BSC_RPC_URL || "https://binance.org",
        wss: process.env.BSC_WSS_URL || null,
        symbol: "BNB"
    },
    polygon: {
        rpc: process.env.POLYGON_RPC_URL || "https://polygon-rpc.com",
        wss: process.env.POLYGON_WSS_URL || null,
        symbol: "POL"
    },
    base: {
        rpc: process.env.BASE_RPC_URL || "https://base.org",
        wss: process.env.BASE_WSS_URL || null,
        symbol: "ETH"
    }
};

const TRON_RPC = process.env.TRON_RPC_URL || "https://trongrid.io";
const TRON_API_KEY = process.env.TRON_API_KEY || ""; // Recommended from TronGrid
const SOLANA_RPC = process.env.SOLANA_RPC_URL || "https://solana.com";

const ERC20_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function transfer(address to, uint256 amount) returns (bool)",
    "event Transfer(address indexed from, address indexed to, uint256 value)"
];

// ============================================================================
// 1. SECURITY: ENCRYPT & DECRYPT PRIVATE KEYS FOR DATABASE STORAGE
// ============================================================================

function encryptPrivateKey(privateKey) {
    if (!ENCRYPTION_SECRET || ENCRYPTION_SECRET.length !== 64) {
        throw new Error("ENCRYPTION_SECRET must be a 64-character hex string in .env");
    }
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        Buffer.from(ENCRYPTION_SECRET, "hex"),
        iv
    );
    let encrypted = cipher.update(privateKey, "utf8", "hex");
    encrypted += cipher.final("hex");
    const authTag = cipher.getAuthTag().toString("hex");

    // Store this single string safely in your database
    return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

function decryptPrivateKey(encryptedData) {
    if (!ENCRYPTION_SECRET || ENCRYPTION_SECRET.length !== 64) {
        throw new Error("ENCRYPTION_SECRET must be a 64-character hex string in .env");
    }
    const [ivHex, authTagHex, encryptedHex] = encryptedData.split(":");
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        Buffer.from(ENCRYPTION_SECRET, "hex"),
        Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
    let decrypted = decipher.update(encryptedHex, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
}

// ============================================================================
// 2. WALLET CREATION (EVM, TRON, SOLANA)
// ============================================================================

async function createAllWallets() {
    // 1. EVM Wallet (Works for Ethereum, BSC, Polygon, Base)
    const evmWallet = Wallet.createRandom();

    // 2. Tron Wallet (TRX & TRC-20)
    const tronWeb = new TronWeb({ fullHost: TRON_RPC });
    const tronAccount = await tronWeb.createAccount();

    // 3. Solana Wallet (SOL & SPL)
    const solKeypair = Keypair.generate();
    const solPrivateKeyBase58 = bs58.encode(solKeypair.secretKey);

    return {
        evm: {
            address: evmWallet.address,
            encryptedPrivateKey: encryptPrivateKey(evmWallet.privateKey),
            mnemonic: evmWallet.mnemonic?.phrase // Back up offline; do not store unencrypted
        },
        tron: {
            address: tronAccount.address.base58,
            encryptedPrivateKey: encryptPrivateKey(tronAccount.privateKey)
        },
        solana: {
            address: solKeypair.publicKey.toBase58(),
            encryptedPrivateKey: encryptPrivateKey(solPrivateKeyBase58)
        }
    };
}

// ============================================================================
// 3. EVM OPERATIONS (ETHEREUM, BSC, POLYGON, BASE)
// ============================================================================

function getEvmProvider(network = "ethereum") {
    const net = EVM_NETWORKS[network.toLowerCase()];
    if (!net) throw new Error(`Unsupported EVM network: ${network}`);
    return new JsonRpcProvider(net.rpc);
}

async function getEvmNativeBalance(address, network = "ethereum") {
    const provider = getEvmProvider(network);
    const balanceWei = await provider.getBalance(address);
    return {
        balance: formatEther(balanceWei),
        symbol: EVM_NETWORKS[network.toLowerCase()].symbol
    };
}

async function getEvmTokenBalance(address, tokenAddress, network = "ethereum") {
    const provider = getEvmProvider(network);
    const contract = new Contract(tokenAddress, ERC20_ABI, provider);
    const [rawBalance, decimals, symbol] = await Promise.all([
        contract.balanceOf(address),
        contract.decimals(),
        contract.symbol()
    ]);
    return {
        balance: formatUnits(rawBalance, decimals),
        symbol
    };
}

async function sendEvmNativeCoin(encryptedPrivateKey, toAddress, amount, network = "ethereum") {
    const privateKey = decryptPrivateKey(encryptedPrivateKey);
    const wallet = new Wallet(privateKey, getEvmProvider(network));

    const tx = await wallet.sendTransaction({
        to: toAddress,
        value: parseEther(amount.toString())
    });
    return await tx.wait();
}

async function sendEvmToken(encryptedPrivateKey, tokenAddress, toAddress, amount, network = "ethereum") {
    const privateKey = decryptPrivateKey(encryptedPrivateKey);
    const wallet = new Wallet(privateKey, getEvmProvider(network));
    const contract = new Contract(tokenAddress, ERC20_ABI, wallet);

    const decimals = await contract.decimals();
    const formattedAmount = parseUnits(amount.toString(), decimals);

    const tx = await contract.transfer(toAddress, formattedAmount);
    return await tx.wait();
}

// ============================================================================
// 4. TRON OPERATIONS (TRX & TRC-20 USDT)
// ============================================================================

function getTronClient(privateKey = null) {
    const config = {
        fullHost: TRON_RPC,
        headers: TRON_API_KEY ? { "TRON-PRO-API-KEY": TRON_API_KEY } : {}
    };
    if (privateKey) config.privateKey = privateKey;
    return new TronWeb(config);
}

async function getTronBalances(address, trc20ContractAddress = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t") {
    const tronWeb = getTronClient();
    tronWeb.setAddress(address);

    // Native TRX balance (1 TRX = 1,000,000 SUN)
    const trxSun = await tronWeb.trx.getBalance(address);
    const trxBalance = trxSun / 1e6;

    // TRC-20 Token balance (Default: Mainnet USDT)
    const contract = await tronWeb.contract().at(trc20ContractAddress);
    const rawTokenBalance = await contract.balanceOf(address).call();
    const decimals = Number(await contract.decimals().call());
    const tokenBalance = Number(rawTokenBalance) / Math.pow(10, decimals);

    return {
        trx: trxBalance.toString(),
        token: tokenBalance.toString()
    };
}

async function sendTrx(encryptedPrivateKey, toAddress, amountInTrx) {
    const privateKey = decryptPrivateKey(encryptedPrivateKey);
    const tronWeb = getTronClient(privateKey);
    const amountInSun = Math.round(Number(amountInTrx) * 1e6);

    const tx = await tronWeb.trx.sendTransaction(toAddress, amountInSun);
    return tx;
}

async function sendTrc20Token(encryptedPrivateKey, tokenAddress, toAddress, amount) {
    const privateKey = decryptPrivateKey(encryptedPrivateKey);
    const tronWeb = getTronClient(privateKey);

    const contract = await tronWeb.contract().at(tokenAddress);
    const decimals = Number(await contract.decimals().call());
    const formattedAmount = Math.round(Number(amount) * Math.pow(10, decimals));

    const txId = await contract.transfer(toAddress, formattedAmount).send();
    return txId;
}

// ============================================================================
// 5. SOLANA OPERATIONS (SOL & SPL TOKENS LIKE USDC/USDT)
// ============================================================================

function getSolanaConnection() {
    return new Connection(SOLANA_RPC, "confirmed");
}

async function getSolanaNativeBalance(address) {
    const connection = getSolanaConnection();
    const pubKey = new PublicKey(address);
    const lamports = await connection.getBalance(pubKey);
    return (lamports / LAMPORTS_PER_SOL).toString();
}

async function getSolanaSplBalance(walletAddress, mintAddress) {

}
}
{
    const {
    Wallet,
    JsonRpcProvider,
    Contract,
    parseEther,
    formatEther,
    parseUnits,
    formatUnits
} = require("ethers");

// 1. Configure RPC endpoints for the networks you want to support
// Replace public RPCs with Alchemy, Infura, or QuickNode keys for production
const NETWORKS = {
    ethereum: {
        rpc: process.env.ETH_RPC_URL || "https://llamarpc.com",
        symbol: "ETH"
    },
    bsc: {
        rpc: process.env.BSC_RPC_URL || "https://binance.org",
        symbol: "BNB"
    },
    polygon: {
        rpc: process.env.POLYGON_RPC_URL || "https://polygon-rpc.com",
        symbol: "POL"
    },
    base: {
        rpc: process.env.BASE_RPC_URL || "https://base.org",
        symbol: "ETH"
    }
};

// Minimal ABI required to check balances and transfer any ERC-20 / BEP-20 token
const ERC20_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function transfer(address to, uint256 amount) returns (bool)"
];

function getProvider(network = "ethereum") {
    const net = NETWORKS[network.toLowerCase()];
    if (!net) {
        throw new Error(`Unsupported network: ${network}`);
    }
    return new JsonRpcProvider(net.rpc);
}

/**
 * 1. Create a new wallet (works across all EVM networks)
 */
function createWallet() {
    const wallet = Wallet.createRandom();

    return {
        address: wallet.address, // Share this to receive coins/tokens on any EVM chain
        privateKey: wallet.privateKey, // KEEP SECRET!
        mnemonic: wallet.mnemonic?.phrase // KEEP SECRET!
    };
}

/**
 * 2. Load an existing wallet connected to a specific network
 */
function loadWallet(privateKey, network = "ethereum") {
    if (!privateKey) {
        throw new Error("Private key is required");
    }
    const provider = getProvider(network);
    return new Wallet(privateKey, provider);
}

/**
 * 3. Check Native Coin Balance (ETH, BNB, POL)
 */
async function getNativeBalance(address, network = "ethereum") {
    const provider = getProvider(network);
    const balanceWei = await provider.getBalance(address);
    return {
        balance: formatEther(balanceWei),
        symbol: NETWORKS[network.toLowerCase()].symbol
    };
}

/**
 * 4. Check ERC-20 / BEP-20 Token Balance (USDT, USDC, etc.)
 */
async function getTokenBalance(address, tokenContractAddress, network = "ethereum") {
    const provider = getProvider(network);
    const tokenContract = new Contract(tokenContractAddress, ERC20_ABI, provider);

    const [rawBalance, decimals, symbol] = await Promise.all([
        tokenContract.balanceOf(address),
        tokenContract.decimals(),
        tokenContract.symbol()
    ]);

    return {
        balance: formatUnits(rawBalance, decimals),
        symbol
    };
}

/**
 * 5. Send Native Coin (ETH, BNB, POL)
 */
async function sendNativeCoin(privateKey, toAddress, amount, network = "ethereum") {
    const wallet = loadWallet(privateKey, network);

    const tx = await wallet.sendTransaction({
        to: toAddress,
        value: parseEther(amount.toString())
    });

    return await tx.wait();
}

/**
 * 6. Send ERC-20 / BEP-20 Token (USDT, USDC, etc.)
 */
async function sendToken(privateKey, tokenContractAddress, toAddress, amount, network = "ethereum") {
    const wallet = loadWallet(privateKey, network);
    const tokenContract = new Contract(tokenContractAddress, ERC20_ABI, wallet);

    // Fetch token decimals dynamically (e.g., USDT/USDC use 6 on Ethereum/Polygon, 18 on BSC)
    const decimals = await tokenContract.decimals();
    const formattedAmount = parseUnits(amount.toString(), decimals);

    const tx = await tokenContract.transfer(toAddress, formattedAmount);
    return await tx.wait();
}

/**
 * 7. Sign a message
 */
async function signMessage(privateKey, message) {
    const wallet = new Wallet(privateKey);
    return wallet.signMessage(message);
}

module.exports = {
    createWallet,
    loadWallet,
    getNativeBalance,
    getTokenBalance,
    sendNativeCoin,
    sendToken,
    signMessage
};
const { Wallet, JsonRpcProvider, parseEther, formatEther } = require("ethers");

// Replace with your RPC URL (e.g., from Alchemy, Infura, or a public RPC)
const RPC_URL = process.env.RPC_URL || "https://llamarpc.com";
const provider = new JsonRpcProvider(RPC_URL);

/**
 * 1. Create a new wallet connected to the network
 * Note: Save the privateKey or mnemonic securely! If lost, funds cannot be recovered.
 */
function createWallet() {
    const randomWallet = Wallet.createRandom();
    // Connect the wallet to the provider so it can interact with the blockchain
    const connectedWallet = randomWallet.connect(provider);

    return {
        address: connectedWallet.address, // Share this address to receive coins
        privateKey: connectedWallet.privateKey, // KEEP SECRET! Needed to restore wallet
        mnemonic: randomWallet.mnemonic?.phrase, // KEEP SECRET! 12-word backup phrase
        wallet: connectedWallet
    };
}

/**
 * 2. Load an existing wallet using a private key
 * (Required so you don't generate a brand new empty wallet every time your app restarts)
 */
function loadWallet(privateKey) {
    if (!privateKey) {
        throw new Error("Private key is required");
    }
    return new Wallet(privateKey, provider);
}

/**
 * 3. Check wallet balance (to verify received coins)
 */
async function getBalance(address) {
    const balanceWei = await provider.getBalance(address);
    return formatEther(balanceWei); // Converts Wei to readable ETH/BNB/MATIC
}

/**
 * 4. Send real coins to another address
 */
async function sendCoin(wallet, toAddress, amountInEther) {
    if (!wallet || typeof wallet.sendTransaction !== "function") {
        throw new Error("Invalid wallet");
    }

    // Ensure the wallet is connected to a provider
    const connectedWallet = wallet.provider ? wallet : wallet.connect(provider);

    const tx = await connectedWallet.sendTransaction({
        to: toAddress,
        value: parseEther(amountInEther.toString()) // Converts e.g. "0.01" into Wei
    });

    // Wait for the transaction to be mined/confirmed on the blockchain
    const receipt = await tx.wait();
    return receipt;
}

/**
 * 5. Sign a message (kept from your original code)
 */
async function signMessage(wallet, message) {
    if (!wallet || typeof wallet.signMessage !== "function") {
        throw new Error("Invalid wallet");
    }

    return wallet.signMessage(message);
}

module.exports = {
    createWallet,
    loadWallet,
    getBalance,
    sendCoin,
    signMessage
};

}

}