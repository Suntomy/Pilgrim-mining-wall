const { Wallet } = require("ethers");

function createWallet() {
    const wallet = Wallet.createRandom();

    return {
        address: wallet.address,
        wallet
    };
}

async function signMessage(wallet, message) {
    if (!wallet || typeof wallet.signMessage !== "function") {
        throw new Error("Invalid wallet");
    }

    return wallet.signMessage(message);
}

module.exports = {
    createWallet,
    signMessage
};
{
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
{
    const crypto = require("crypto");

async function callWalletApi(endpoint, body = {}) {
    const timestamp = Date.now().toString();
    const signature = crypto
        .createHmac("sha256", process.env.INTERNAL_HMAC_SECRET)
        .update(`${timestamp}${JSON.stringify(body)}`)
        .digest("hex");

    const response = await fetch(`http://localhost:3000${endpoint}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "x-api-key": process.env.INTERNAL_API_KEY,
            "x-timestamp": timestamp,
            "x-signature": signature
        },
        body: JSON.stringify(body)
    });

    return response.json();
}
{
    require("dotenv").config();
const express = require("express");
const db = require("./db");
const walletService = require("./walletService");
const { requireInternalAuth } = require("./authMiddleware");
const webhookRoutes = require("./webhooks");
const ninja = require("./ninjaRobot");

const app = express();
app.use(express.json());

// ============================================================================
// 1. PUBLIC WEBHOOK ENDPOINTS (Verified via Provider Signatures)
// ============================================================================
app.use("/webhooks", webhookRoutes);

// ============================================================================
// 2. PROTECTED INTERNAL WALLET ROUTES (Requires API Key + HMAC Signature)
// ============================================================================
app.use("/api/wallets", requireInternalAuth);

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

        const generated = await ninja.executeWithAutoFix("CREATE_WALLETS", () =>
            walletService.createAllWallets()
        );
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

app.get("/api/wallets/:userId/balances", async (req, res) => {
    try {
        const user = await db.getUserWallets(req.params.userId);
        if (!user) return res.status(404).json({ error: "User wallet not found" });

        const [ethBal, bscBal, tronBal, solBal] = await ninja.executeWithAutoFix("FETCH_BALANCES", () =>
            Promise.all([
                walletService.getEvmNativeBalance(user.evm.address, "ethereum"),
                walletService.getEvmNativeBalance(user.evm.address, "bsc"),
                walletService.getTronBalances(user.tron.address),
                walletService.getSolanaNativeBalance(user.solana.address)
            ])
        );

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

app.post("/api/wallets/send", async (req, res) => {
    try {
        const { userId, chain, assetType, tokenAddress, toAddress, amount } = req.body;
        const user = await db.getUserWallets(userId);
        if (!user) return res.status(404).json({ error: "User wallet not found" });

        const receipt = await ninja.executeWithAutoFix(`SEND_${chain.toUpperCase()}`, async () => {
            if (["ethereum", "bsc", "polygon", "base"].includes(chain)) {
                return assetType === "token"
                    ? await walletService.sendEvmToken(user.evm.encryptedPrivateKey, tokenAddress, toAddress, amount, chain)
                    : await walletService.sendEvmNativeCoin(user.evm.encryptedPrivateKey, toAddress, amount, chain);
            } else if (chain === "tron") {
                return assetType === "token"
                    ? await walletService.sendTrc20Token(user.tron.encryptedPrivateKey, tokenAddress, toAddress, amount)
                    : await walletService.sendTrx(user.tron.encryptedPrivateKey, toAddress, amount);
            } else if (chain === "solana") {
                return assetType === "token"
                    ? await walletService.sendSolanaSplToken(user.solana.encryptedPrivateKey, tokenAddress, toAddress, amount)
                    : await walletService.sendSol(user.solana.encryptedPrivateKey, toAddress, amount);
            }
            throw new Error("Unsupported chain");
        });

        res.json({ success: true, receipt });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================================
// 3. GLOBAL CRASH GUARD & SERVER STARTUP
// ============================================================================
process.on("unhandledRejection", (reason) => {
    ninja.log("ERR", "UNHANDLED_REJECTION", reason?.message || String(reason));
});

process.on("uncaughtException", (err) => {
    ninja.log("ERR", "UNCAUGHT_EXCEPTION", err.message);
});

async function start() {
    await db.initDatabase();
    ninja.start();

    const port = process.env.PORT || 3000;
    app.listen(port, () => {
        ninja.log("OK", "SERVER", `Secure Crypto Wallet API & Webhooks listening on port ${port}`);
    });
}

start();

}
{
    const express = require("express");
const crypto = require("crypto");
const db = require("./db");
const walletService = require("./walletService");
const ninja = require("./ninjaRobot");

const router = express.Router();

// Helper to match incoming deposit address to a user in DB
async function findUserByAddress(chainType, address) {
    const allUsers = await db.getAllWallets();
    const target = address.toLowerCase();
    return allUsers.find((u) => u[chainType]?.address?.toLowerCase() === target);
}

/**
 * 1. EVM Webhook (Supports Alchemy Notify & Moralis Streams)
 * POST /webhooks/evm
 */
router.post("/evm", async (req, res) => {
    try {
        // Verify Alchemy HMAC Signature if configured
        const alchemySig = req.headers["x-alchemy-signature"];
        if (alchemySig && process.env.ALCHEMY_SIGNING_KEY) {
            const hmac = crypto
                .createHmac("sha256", process.env.ALCHEMY_SIGNING_KEY)
                .update(JSON.stringify(req.body))
                .digest("hex");
            if (alchemySig !== hmac) {
                ninja.log("WARN", "WEBHOOK_EVM", "Rejected spoofed Alchemy webhook signature");
                return res.status(401).json({ error: "Invalid webhook signature" });
            }
        }

        // Acknowledge webhook immediately so provider doesn't time out
        res.status(200).json({ received: true });

        // Normalize Alchemy Notify or Moralis Stream events
        const activities = req.body?.event?.activity || req.body?.erc20Transfers || [];
        const network = (req.body?.event?.network || "bsc").toLowerCase().includes("matic")
            ? "polygon"
            : (req.body?.event?.network || "bsc").toLowerCase().includes("eth")
            ? "ethereum"
            : "bsc";

        for (const tx of activities) {
            const toAddress = tx.toAddress || tx.to;
            const txHash = tx.hash || tx.transactionHash;
            const value = String(tx.value || tx.valueWithDecimals || "0");
            const tokenContract = tx.rawContract?.address || tx.contract || null;
            const asset = tx.asset || tx.tokenSymbol || "NATIVE";

            if (!toAddress || parseFloat(value) <= 0) continue;

            const user = await findUserByAddress("evm", toAddress);
            if (!user) continue;

            ninja.log("OK", "WEBHOOK_EVM", `Deposit detected: ${value} ${asset} on ${network} for ${user.userId}`);
            await db.recordDeposit(txHash, user.userId, network, asset, value);

            // Auto-sweep in background with Ninja self-healing
            const sweepTask = async () => {
                const receipt = tokenContract
                    ? await walletService.sweepEvmToken(
                          user.evm.encryptedPrivateKey,
                          tokenContract,
                          process.env.MASTER_EVM_ADDRESS,
                          network
                      )
                    : await walletService.sweepEvmNative(
                          user.evm.encryptedPrivateKey,
                          process.env.MASTER_EVM_ADDRESS,
                          network
                      );
                await db.markDepositSwept(txHash, receipt.hash);
                ninja.log("OK", "SWEEP_EVM", `Swept ${asset} to Master Wallet: ${receipt.hash}`);
            };

            await ninja.executeWithAutoFix(`SWEEP_${network.toUpperCase()}`, sweepTask, {
                userId: user.userId,
                chain: network,
                asset,
                run: sweepTask
            });
        }
    } catch (err) {
        ninja.log("ERR", "WEBHOOK_EVM", err.message);
    }
});

/**
 * 2. Solana Webhook (Helius Enhanced Transactions Webhook)
 * POST /webhooks/solana
 */
router.post("/solana", async (req, res) => {
    try {
        const authHeader = req.headers["authorization"];
        if (process.env.HELIUS_AUTH_HEADER && authHeader !== process.env.HELIUS_AUTH_HEADER) {
            ninja.log("WARN", "WEBHOOK_SOL", "Rejected unauthorized Helius webhook");
            return res.status(401).json({ error: "Unauthorized webhook" });
        }

        res.status(200).json({ received: true });

        const events = Array.isArray(req.body) ? req.body : [req.body];
        for (const ev of events) {
            const signature = ev.signature;

            // Check SPL Token Transfers (USDC / USDT)
            for (const transfer of ev.tokenTransfers || []) {
                const user = await findUserByAddress("solana", transfer.toUserAccount);
                if (!user) continue;

                const mint = transfer.mint;
                const amount = String(transfer.tokenAmount);

                ninja.log("OK", "WEBHOOK_SOL", `SPL Deposit: ${amount} (${mint}) for ${user.userId}`);
                await db.recordDeposit(signature, user.userId, "solana", mint, amount);

                const sweepTask = async () => {
                    const sweepSig = await walletService.sweepSolanaSplToken(
                        user.solana.encryptedPrivateKey,
                        mint,
                        process.env.MASTER_SOLANA_ADDRESS
                    );
                    await db.markDepositSwept(signature, sweepSig);
                    ninja.log("OK", "SWEEP_SOL", `Swept SPL token to Master Wallet: ${sweepSig}`);
                };

                await ninja.executeWithAutoFix("SWEEP_SOL_SPL", sweepTask, {
                    userId: user.userId,
                    chain: "solana",
                    asset: mint,
                    run: sweepTask
                });
            }

            // Check Native SOL Transfers
            for (const native of ev.nativeTransfers || []) {
                const user = await findUserByAddress("solana", native.toUserAccount);
                if (!user || native.amount < 1000000) continue; // Ignore dust < 0.001 SOL

                const solAmount = (native.amount / 1e9).toString();
                await db.recordDeposit(signature, user.userId, "solana", "SOL", solAmount);

                const sweepTask = async () => {
                    const sweepSig = await walletService.sweepSol(
                        user.solana.encryptedPrivateKey,
                        process.env.MASTER_SOLANA_ADDRESS
                    );
                    await db.markDepositSwept(signature, sweepSig);
                };

                await ninja.executeWithAutoFix("SWEEP_SOL_NATIVE", sweepTask, {
                    userId: user.userId,
                    chain: "solana",
                    asset: "SOL",
                    run: sweepTask
                });
            }
        }
    } catch (err) {
        ninja.log("ERR", "WEBHOOK_SOL", err.message);
    }
});

/**
 * 3. Tron Webhook (QuickNode Streams / TronGrid Event Watcher)
 * POST /webhooks/tron
 */
router.post("/tron", async (req, res) => {
    try {
        res.status(200).json({ received: true });

        const { toAddress, txHash, amount, contractAddress } = req.body;
        if (!toAddress || !txHash) return;

        const user = await findUserByAddress("tron", toAddress);
        if (!user) return;

        const tokenContract = contractAddress || "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"; // Default TRC-20 USDT
        ninja.log("OK", "WEBHOOK_TRON", `Deposit detected: ${amount} TRC-20 for ${user.userId}`);
        await db.recordDeposit(txHash, user.userId, "tron", "USDT", String(amount));

        const sweepTask = async () => {
            const sweepTx = await walletService.sweepTrc20Token(
                user.tron.encryptedPrivateKey,
                tokenContract,
                process.env.MASTER_TRON_ADDRESS
            );
            await db.markDepositSwept(txHash, sweepTx);
            ninja.log("OK", "SWEEP_TRON", `Swept TRC-20 USDT to Master Wallet: ${sweepTx}`);
        };

        await ninja.executeWithAutoFix("SWEEP_TRON", sweepTask, {
            userId: user.userId,
            chain: "tron",
            asset: "USDT",
            run: sweepTask
        });
    } catch (err) {
        ninja.log("ERR", "WEBHOOK_TRON", err.message);
    }
});

module.exports = router;

}
{
    const { Wallet, JsonRpcProvider, parseUnits } = require("ethers");
const walletService = require("./walletService");

class NinjaRobot {
    constructor() {
        this.failedSweepQueue = [];
        this.rpcHealth = {
            ethereum: true,
            bsc: true,
            polygon: true,
            base: true,
            tron: true,
            solana: true
        };
    }

    log(level, tag, message, meta = null) {
        const time = new Date().toISOString();
        const icon = level === "FIX" ? "🥷🔧" : level === "WARN" ? "🥷⚠️" : level === "ERR" ? "🥷🚨" : "🥷✅";
        console.log(`${icon} [${time}] [NINJA:${tag}] ${message}`);
        if (meta) console.dir(meta, { depth: 3, colors: true });
    }

    /**
     * 1. Automatic Error Diagnosis & Self-Healing Wrapper
     */
    async executeWithAutoFix(taskName, fn, retryContext = null) {
        try {
            return await fn();
        } catch (err) {
            const msg = err.message || String(err);
            this.log("WARN", taskName, `Detected failure: ${msg}`);

            // FIX 1: Nonce collision / replacement underpriced on EVM
            if (msg.includes("nonce") || msg.includes("replacement fee too low") || msg.includes("underpriced")) {
                this.log("FIX", taskName, "Nonce/Gas collision detected. Waiting 4s for mempool sync and retrying...");
                await new Promise((r) => setTimeout(r, 4000));
                return await fn();
            }

            // FIX 2: RPC Rate Limit (HTTP 429) or Timeout
            if (msg.includes("429") || msg.includes("timeout") || msg.includes("ECONNRESET") || msg.includes("SERVER_ERROR")) {
                this.log("FIX", taskName, "RPC rate-limit/timeout hit. Backing off 5s and retrying...");
                await new Promise((r) => setTimeout(r, 5000));
                return await fn();
            }

            // FIX 3: Insufficient Gas in User Wallet -> Queue for Gas Tank Top-Up & Retry
            if (msg.includes("insufficient funds") || msg.includes("Insufficient gas") || msg.includes("energy")) {
                this.log("ERR", taskName, "Gas Tank or User Wallet out of native gas! Queuing task for auto-recovery.");
                if (retryContext) this.enqueueFailedSweep(retryContext);
                await this.auditGasTanks();
                throw err;
            }

            // Unrecoverable error -> Queue sweep if applicable so funds are never forgotten
            if (retryContext) {
                this.enqueueFailedSweep(retryContext);
            }
            this.log("ERR", taskName, `Unresolved error logged for inspection: ${msg}`);
            throw err;
        }
    }

    /**
     * 2. Queue failed sweeps and automatically retry them every 45 seconds
     */
    enqueueFailedSweep(sweepJob) {
        const exists = this.failedSweepQueue.some(
            (j) => j.userId === sweepJob.userId && j.chain === sweepJob.chain && j.asset === sweepJob.asset
        );
        if (!exists) {
            this.failedSweepQueue.push({ ...sweepJob, attempts: 1 });
            this.log("FIX", "QUEUE", `Added failed sweep to Ninja Retry Queue (${this.failedSweepQueue.length} pending)`, sweepJob);
        }
    }

    async processRetryQueue() {
        if (this.failedSweepQueue.length === 0) return;
        this.log("FIX", "RETRY", `Processing ${this.failedSweepQueue.length} queued sweep(s)...`);

        const remaining = [];
        for (const job of this.failedSweepQueue) {
            try {
                await job.run();
                this.log("OK", "RETRY", `Successfully healed and swept ${job.asset} on ${job.chain} for ${job.userId}`);
            } catch (err) {
                job.attempts += 1;
                if (job.attempts <= 5) {
                    remaining.push(job);
                    this.log("WARN", "RETRY", `Attempt ${job.attempts}/5 failed for ${job.userId}: ${err.message}`);
                } else {
                    this.log("ERR", "DEAD_LETTER", `Max retries reached for ${job.userId}. Manual intervention needed.`, job);
                }
            }
        }
        this.failedSweepQueue = remaining;
    }

    /**
     * 3. Audit Gas Tanks across EVM, Tron, and Solana so sweeps never stall
     */
    async auditGasTanks() {
        try {
            if (process.env.GAS_TANK_EVM_ENCRYPTED_KEY) {
                const evmPriv = walletService.decryptPrivateKey(process.env.GAS_TANK_EVM_ENCRYPTED_KEY);
                const evmAddress = new Wallet(evmPriv).address;

                const checks = [
                    { net: "ethereum", min: Number(process.env.MIN_GAS_ETH || 0.02) },
                    { net: "bsc", min: Number(process.env.MIN_GAS_BNB || 0.05) },
                    { net: "polygon", min: Number(process.env.MIN_GAS_POL || 10) }
                ];

                for (const c of checks) {
                    const bal = await walletService.getEvmNativeBalance(evmAddress, c.net);
                    if (parseFloat(bal.balance) < c.min) {
                        this.log("WARN", "GAS_TANK", `LOW ${bal.symbol} GAS ON ${c.net.toUpperCase()}: ${bal.balance} (Min: ${c.min}). Top up ${evmAddress}`);
                    }
                }
            }

            if (process.env.GAS_TANK_SOLANA_ENCRYPTED_KEY) {
                const bs58 = require("bs58").default || require("bs58");
                const { Keypair } = require("@solana/web3.js");
                const solKeypair = Keypair.fromSecretKey(
                    bs58.decode(walletService.decryptPrivateKey(process.env.GAS_TANK_SOLANA_ENCRYPTED_KEY))
                );
                const solBal = await walletService.getSolanaNativeBalance(solKeypair.publicKey.toBase58());
                const minSol = Number(process.env.MIN_GAS_SOL || 0.2);
                if (parseFloat(solBal) < minSol) {
                    this.log("WARN", "GAS_TANK", `LOW SOL GAS: ${solBal} SOL (Min: ${minSol}). Top up ${solKeypair.publicKey.toBase58()}`);
                }
            }
        } catch (err) {
            this.log("ERR", "GAS_AUDIT", `Failed to audit gas tanks: ${err.message}`);
        }
    }

    /**
     * 4. Start background Ninja health & recovery loops
     */
    start() {
        this.log("OK", "BOOT", "Ninja Self-Healing Monitor active.");
        this.auditGasTanks();
        setInterval(() => this.processRetryQueue(), 45000); // Retry failed sweeps every 45s
        setInterval(() => this.auditGasTanks(), 300000);   // Audit gas tanks every 5m
    }
}

module.exports = new NinjaRobot();

}
}
{
    const crypto = require("crypto");

/**
 * Protects internal API endpoints (/api/wallets/*).
 * Requires headers:
 *   x-api-key: <INTERNAL_API_KEY>
 *   x-timestamp: <Unix timestamp in milliseconds>
 *   x-signature: HMAC_SHA256(INTERNAL_HMAC_SECRET, timestamp + JSON.stringify(req.body))
 */
function requireInternalAuth(req, res, next) {
    try {
        const apiKey = req.headers["x-api-key"];
        const timestamp = req.headers["x-timestamp"];
        const signature = req.headers["x-signature"];

        if (!apiKey || !timestamp || !signature) {
            return res.status(401).json({ error: "Missing authentication headers" });
        }

        // 1. Constant-time API key comparison
        const expectedKey = process.env.INTERNAL_API_KEY || "";
        if (
            apiKey.length !== expectedKey.length ||
            !crypto.timingSafeEqual(Buffer.from(apiKey), Buffer.from(expectedKey))
        ) {
            return res.status(403).json({ error: "Invalid API key" });
        }

        // 2. Reject requests older than 60 seconds (Replay Attack Protection)
        const now = Date.now();
        const reqTime = Number(timestamp);
        if (Number.isNaN(reqTime) || Math.abs(now - reqTime) > 60000) {
            return res.status(401).json({ error: "Request timestamp expired or invalid" });
        }

        // 3. Verify HMAC-SHA256 payload signature
        const payload = `${timestamp}${JSON.stringify(req.body || {})}`;
        const expectedSig = crypto
            .createHmac("sha256", process.env.INTERNAL_HMAC_SECRET)
            .update(payload)
            .digest("hex");

        if (
            signature.length !== expectedSig.length ||
            !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))
        ) {
            return res.status(403).json({ error: "Invalid HMAC signature" });
        }

        next();
    } catch (err) {
        return res.status(500).json({ error: "Authentication verification failed" });
    }
}

module.exports = { requireInternalAuth };

}
{
    # Internal Backend-to-Backend API Auth (Generate random 64-char hex strings)
INTERNAL_API_KEY=your_super_secret_internal_api_key_here
INTERNAL_HMAC_SECRET=your_super_secret_hmac_signing_key_here

# Webhook Verification Secrets (Provided by Alchemy, Moralis, or Helius dashboards)
ALCHEMY_SIGNING_KEY=whsec_your_alchemy_signing_key
MORALIS_STREAM_SECRET=your_moralis_stream_secret
HELIUS_AUTH_HEADER=Bearer your_helius_webhook_secret

# Ninja Robot Gas Tank Alert Thresholds
MIN_GAS_ETH=0.02
MIN_GAS_BNB=0.05
MIN_GAS_POL=10
MIN_GAS_TRX=200
MIN_GAS_SOL=0.2

}
{
    FROM node:20-alpine

# Create non-root user for container security
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /usr/src/app

# Copy package manifests first for Docker layer caching
COPY package*.json ./
RUN npm ci --only=production

# Copy application source files
COPY . .

# Restrict file permissions to non-root user
RUN chown -R appuser:appgroup /usr/src/app
USER appuser

EXPOSE 3000

# Lightweight container healthcheck
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

CMD ["node", "server.js"]

}
{
   node_modules
npm-debug.log
.env
.git
.gitignore
testSuite.js
 
}
{
    version: "3.9"

services:
  wallet-api:
    build: .
    container_name: crypto-wallet-api
    restart: unless-stopped
    ports:
      - "3000:3000"
    env_file:
      - .env
    environment:
      # Points automatically to the internal Docker MongoDB container
      MONGO_URI: mongodb://mongodb:27017/crypto_wallet_db
      POSTGRES_URI: postgresql://walletadmin:strongpassword@postgres:5432/crypto_wallet_db
    depends_on:
      - mongodb
    networks:
      - wallet-net

  mongodb:
    image: mongo:7
    container_name: wallet-mongodb
    restart: unless-stopped
    volumes:
      - mongo_data:/data/db
    networks:
      - wallet-net

  # Optional: Uncomment if you set DB_TYPE=postgres in .env
  # postgres:
  #   image: postgres:16-alpine
  #   container_name: wallet-postgres
  #   restart: unless-stopped
  #   environment:
  #     POSTGRES_USER: walletadmin
  #     POSTGRES_PASSWORD: strongpassword
  #     POSTGRES_DB: crypto_wallet_db
  #   volumes:
  #     - pg_data:/var/lib/postgresql/data
  #   networks:
  #     - wallet-net

volumes:
  mongo_data:
  pg_data:

networks:
  wallet-net:
    driver: bridge

}
{
    require("dotenv").config();
const crypto = require("crypto");
const assert = require("assert");
const walletService = require("./walletService");

const BASE_URL = `http://localhost:${process.env.PORT || 3000}`;

// Helper to sign internal API requests with HMAC-SHA256
async function signedRequest(method, path, body = null) {
    const timestamp = Date.now().toString();
    const bodyString = body ? JSON.stringify(body) : "{}";
    const signature = crypto
        .createHmac("sha256", process.env.INTERNAL_HMAC_SECRET)
        .update(`${timestamp}${bodyString}`)
        .digest("hex");

    const options = {
        method,
        headers: {
            "Content-Type": "application/json",
            "x-api-key": process.env.INTERNAL_API_KEY,
            "x-timestamp": timestamp,
            "x-signature": signature
        }
    };

    if (body && method !== "GET") {
        options.body = JSON.stringify(body);
    }

    const res = await fetch(`${BASE_URL}${path}`, options);
    const data = await res.json();
    return { status: res.status, data };
}

async function runTests() {
    console.log("🧪 Starting Crypto Wallet & Ninja Robot Verification Suite...\n");

    // ------------------------------------------------------------------------
    // TEST 1: AES-256-GCM Encryption & Decryption Integrity
    // ------------------------------------------------------------------------
    const sampleKey = "0xabc123def4567890abc123def4567890abc123def4567890abc123def4567890";
    const encrypted = walletService.encryptPrivateKey(sampleKey);
    const decrypted = walletService.decryptPrivateKey(encrypted);
    assert.strictEqual(decrypted, sampleKey, "Decrypted key must match original");
    console.log("✅ [PASS] Test 1: AES-256-GCM Private Key Encryption/Decryption");

    // ------------------------------------------------------------------------
    // TEST 2: Security Middleware Blocks Unsigned Requests
    // ------------------------------------------------------------------------
    const unauthRes = await fetch(`${BASE_URL}/api/wallets/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "hacker_01" })
    });
    assert.strictEqual(unauthRes.status, 401, "Unsigned request must return 401");
    console.log("✅ [PASS] Test 2: Unauthorized Request Blocked (401)");

    // ------------------------------------------------------------------------
    // TEST 3: Create Multi-Chain Wallets (EVM, Tron, Solana)
    // ------------------------------------------------------------------------
    const testUserId = `test_user_${Date.now()}`;
    const createRes = await signedRequest("POST", "/api/wallets/create", { userId: testUserId });
    assert.strictEqual(createRes.status, 200, "Wallet creation must succeed");
    assert.ok(createRes.data.addresses.evm.startsWith("0x"), "Valid EVM address generated");
    assert.ok(createRes.data.addresses.tron.startsWith("T"), "Valid Tron address generated");
    assert.ok(createRes.data.addresses.solana.length >= 32, "Valid Solana address generated");
    console.log("✅ [PASS] Test 3: Multi-Chain Wallets Generated & Saved to DB");
    console.log("   -> Addresses:", createRes.data.addresses);

    // ------------------------------------------------------------------------
    // TEST 4: Fetch Live Multi-Chain Balances
    // ------------------------------------------------------------------------
    const balRes = await signedRequest("GET", `/api/wallets/${testUserId}/balances`);
    assert.strictEqual(balRes.status, 200, "Balance fetch must return 200");
    console.log("✅ [PASS] Test 4: Live Multi-Chain Balances Fetched");
    console.log("   -> Balances:", balRes.data.balances);

    // ------------------------------------------------------------------------
    // TEST 5: Simulate Incoming EVM Deposit Webhook (Triggers Ninja Auto-Sweep)
    // ------------------------------------------------------------------------
    const mockWebhookPayload = {
        event: {
            network: "BSC_MAINNET",
            activity: [
                {
                    toAddress: createRes.data.addresses.evm,
                    hash: `0xmocktxhash_${Date.now()}`,
                    value: 25.5,
                    asset: "USDT",
                    rawContract: {
                        address: "0x55d398326f99059fF775485246999027B3197955"
                    }
                }
            ]
        }
    };

    const webhookHeaders = { "Content-Type": "application/json" };
    if (process.env.ALCHEMY_SIGNING_KEY) {
        webhookHeaders["x-alchemy-signature"] = crypto
            .createHmac("sha256", process.env.ALCHEMY_SIGNING_KEY)
            .update(JSON.stringify(mockWebhookPayload))
            .digest("hex");
    }

    const whRes = await fetch(`${BASE_URL}/webhooks/evm`, {
        method: "POST",
        headers: webhookHeaders,
        body: JSON.stringify(mockWebhookPayload)
    });
    assert.strictEqual(whRes.status, 200, "Webhook must acknowledge with 200");
    console.log("✅ [PASS] Test 5: EVM Webhook Acknowledged (Check server console for Ninja Robot sweep & retry queue logs)");

    console.log("\n🎉 All verification tests completed successfully!");
}

runTests().catch((err) => {
    console.error("❌ Test Suite Failed:", err);
    process.exit(1);
});

}
{
    # Rate-limit zone to protect webhook and API endpoints from floods
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=30r/s;

server {
    listen 80;
    server_name ://yourdomain.com;

    # Allow Let's Encrypt ACME challenge
    location /.well-known/acme-challenge/ {
        root /var/www/html;
    }

    # Redirect all plain HTTP traffic to HTTPS
    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name ://yourdomain.com;

    # SSL Certificates (Populated automatically by Certbot in Step C)
    ssl_certificate /etc/letsencrypt/live/://yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/://yourdomain.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;

    # Security Headers
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # 1. Public Webhook Endpoints (Alchemy, Moralis, Helius, Tron)
    location /webhooks/ {
        limit_req zone=api_limit burst=50 nodelay;
        proxy_pass http://127.0.0;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 2. Protected Internal Wallet API
    # Optional: Uncomment 'allow' lines below to lock /api/wallets/ strictly to your main backend's IP
    location /api/wallets/ {
        # allow 203.0.113.10;  # Your main backend server IP
        # deny all;

        limit_req zone=api_limit burst=20 nodelay;
        proxy_pass http://127.0.0;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 3. Health Check Endpoint
    location /health {
        proxy_pass http://127.0.0;
    }
}

}
{
    {
  "name": "crypto-wallet-service",
  "version": "1.0.0",
  "description": "Multi-chain crypto wallet, webhook listener, auto-sweeper, and self-healing Ninja Robot",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "test": "node testSuite.js",
    "gen:secret": "node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
    "backup": "bash scripts/backupDb.sh"
  },
  "dependencies": {
    "@solana/spl-token": "^0.4.9",
    "@solana/web3.js": "^1.95.8",
    "bs58": "^6.0.0",
    "dotenv": "^16.4.7",
    "ethers": "^6.13.4",
    "express": "^4.21.2",
    "mongoose": "^8.9.3",
    "pg": "^8.13.1",
    "tronweb": "^6.0.0"
  },
  "engines": {
    "node": ">=20.0.0"
  }
}

}
{
    node_modules/
.env
*.dump
*.sql.gz
*.gz.enc
npm-debug.log*

}
}
{
    # Backup Destination (Cloudflare R2 or AWS S3)
BACKUP_BUCKET_NAME=my-crypto-wallet-backups
BACKUP_S3_ENDPOINT=https://<YOUR_CLOUDFLARE_ACCOUNT_ID>.r2.cloudflarestorage.com
AWS_ACCESS_KEY_ID=your_r2_or_s3_access_key
AWS_SECRET_ACCESS_KEY=your_r2_or_s3_secret_key

}
{
    #!/usr/bin/env bash
set -euo pipefail

# Load environment variables from project root .env
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
set -a
source "$PROJECT_DIR/.env"
set +a

TIMESTAMP=$(date +"%Y-%m-%d_%H-%M-%S")
BACKUP_DIR="/tmp/wallet_backups"
mkdir -p "$BACKUP_DIR"

echo "🥷📦 [$TIMESTAMP] Starting encrypted database backup ($DB_TYPE)..."

if [ "${DB_TYPE:-mongodb}" = "postgres" ]; then
    RAW_FILE="$BACKUP_DIR/pg_wallet_${TIMESTAMP}.sql.gz"
    docker exec wallet-postgres pg_dump -U walletadmin crypto_wallet_db | gzip > "$RAW_FILE"
else
    RAW_FILE="$BACKUP_DIR/mongo_wallet_${TIMESTAMP}.archive.gz"
    docker exec wallet-mongodb mongodump --db=crypto_wallet_db --archive --gzip > "$RAW_FILE"
fi

# Encrypt the compressed backup using AES-256-CBC with ENCRYPTION_SECRET
ENCRYPTED_FILE="${RAW_FILE}.enc"
openssl enc -aes-256-cbc -salt -pbkdf2 -in "$RAW_FILE" -out "$ENCRYPTED_FILE" -pass pass:"$ENCRYPTION_SECRET"

# Remove unencrypted temporary dump immediately
rm -f "$RAW_FILE"

# Upload encrypted archive to Cloudflare R2 or AWS S3
ENDPOINT_FLAG=""
if [ -n "${BACKUP_S3_ENDPOINT:-}" ]; then
    ENDPOINT_FLAG="--endpoint-url $BACKUP_S3_ENDPOINT"
fi

aws s3 cp "$ENCRYPTED_FILE" "s3://${BACKUP_BUCKET_NAME}/backups/$(basename "$ENCRYPTED_FILE")" $ENDPOINT_FLAG

# Clean up local encrypted file
rm -f "$ENCRYPTED_FILE"

echo "🥷✅ [$TIMESTAMP] Backup encrypted and uploaded successfully to s3://${BACKUP_BUCKET_NAME}/backups/"

}
{
    async function getUserDeposits(userId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query(
            "SELECT tx_hash, chain, asset, amount, swept, created_at FROM deposit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10",
            [userId]
        );
        return res.rows;
    } else {
        return await MongoDepositLog.find({ userId })
            .sort({ createdAt: -1 })
            .limit(10)
            .select("-_id txHash chain asset amount swept createdAt")
            .lean();
    }
}
{
    async function getUserDeposits(userId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query(
            "SELECT tx_hash, chain, asset, amount, swept, created_at FROM deposit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10",
            [userId]
        );
        return res.rows;
    } else {
        return await MongoDepositLog.find({ userId })
            .sort({ createdAt: -1 })
            .limit(10)
            .select("-_id txHash chain asset amount swept createdAt")
            .lean();
    }
}
{
    app.get("/api/wallets/:userId/deposits", async (req, res) => {
    try {
        const deposits = await db.getUserDeposits(req.params.userId);
        res.json({ userId: req.params.userId, deposits });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});
{
    app.get("/api/wallets/:userId/deposits", async (req, res) => {
    try {
        const deposits = await db.getUserDeposits(req.params.userId);
        res.json({ userId: req.params.userId, deposits });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});
{
    import React, { useState, useEffect } from "react";

const NETWORK_OPTIONS = [
    { id: "trc20", label: "USDT (Tron TRC-20)", chainKey: "tron", badge: "Lowest Fee" },
    { id: "bep20", label: "USDT (BSC BEP-20)", chainKey: "evm", badge: "Fast" },
    { id: "erc20", label: "USDT / ETH (Ethereum)", chainKey: "evm", badge: "Mainnet" },
    { id: "polygon", label: "USDT / USDC (Polygon)", chainKey: "evm", badge: "Low Fee" },
    { id: "solana", label: "USDC / SOL (Solana)", chainKey: "solana", badge: "Instant" }
];

export default function CryptoCheckout({ userId }) {
    const [addresses, setAddresses] = useState(null);
    const [selectedNet, setSelectedNet] = useState(NETWORK_OPTIONS[0]);
    const [copied, setCopied] = useState(false);
    const [latestDeposit, setLatestDeposit] = useState(null);
    const [loading, setLoading] = useState(true);

    // 1. Fetch or create user's deposit addresses via your main app backend
    useEffect(() => {
        async function loadAddresses() {
            try {
                const res = await fetch("/api/checkout/crypto-addresses", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ userId })
                });
                const data = await res.json();
                setAddresses(data.addresses);
            } catch (err) {
                console.error("Failed to load crypto addresses:", err);
            } finally {
                setLoading(false);
            }
        }
        loadAddresses();
    }, [userId]);

    // 2. Poll every 8 seconds to detect when webhook confirms user's deposit
    useEffect(() => {
        if (!addresses) return;

        const initialCountRef = { count: null };
        const interval = setInterval(async () => {
            try {
                const res = await fetch(`/api/checkout/crypto-deposits/${userId}`);
                const data = await res.json();
                const list = data.deposits || [];

                if (initialCountRef.count === null) {
                    initialCountRef.count = list.length;
                } else if (list.length > initialCountRef.count) {
                    setLatestDeposit(list[0]); // New deposit arrived!
                    clearInterval(interval);
                }
            } catch (err) {
                console.error("Deposit poll error:", err);
            }
        }, 8000);

        return () => clearInterval(interval);
    }, [addresses, userId]);

    if (loading) return <div>Generating secure deposit address...</div>;
    if (!addresses) return <div>Unable to load payment addresses. Please refresh.</div>;

    const activeAddress = addresses[selectedNet.chainKey];
    const qrUrl = `https://qrserver.com{encodeURIComponent(activeAddress)}`;

    const handleCopy = () => {
        navigator.clipboard.writeText(activeAddress);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
    };

    return (
        <div style={{ maxWidth: 420, padding: 24, border: "1px solid #e2e8f0", borderRadius: 12, fontFamily: "sans-serif" }}>
            <h3 style={{ marginTop: 0 }}>Deposit Crypto</h3>

            {latestDeposit ? (
                <div style={{ padding: 16, backgroundColor: "#ecfdf5", border: "1px solid #10b981", borderRadius: 8 }}>
                    <strong>✅ Deposit Confirmed!</strong>
                    <p style={{ margin: "8px 0 0" }}>
                        Received <b>{latestDeposit.amount} {latestDeposit.asset}</b> on {latestDeposit.chain.toUpperCase()}.
                    </p>
                </div>
            ) : (
                <>
                    <label style={{ display: "block", fontSize: 13, marginBottom: 6, color: "#475569" }}>
                        Select Network
                    </label>
                    <select
                        value={selectedNet.id}
                        onChange={(e) => setSelectedNet(NETWORK_OPTIONS.find((n) => n.id === e.target.value))}
                        style={{ width: "100%", padding: 10, borderRadius: 8, marginBottom: 16 }}
                    >
                        {NETWORK_OPTIONS.map((net) => (
                            <option key={net.id} value={net.id}>
                                {net.label} — {net.badge}
                            </option>
                        ))}
                    </select>

                    <div style={{ textAlign: "center", marginBottom: 16 }}>
                        <img src={qrUrl} alt="Deposit QR Code" style={{ borderRadius: 8, border: "1px solid #cbd5e1" }} />
                    </div>

                    <div style={{ background: "#f8fafc", padding: 12, borderRadius: 8, wordBreak: "break-all", fontSize: 13 }}>
                        <strong>Deposit Address:</strong>
                        <div style={{ marginTop: 4 }}>{activeAddress}</div>
                    </div>

                    <button
                        onClick={handleCopy}
                        style={{
                            width: "100%",
                            marginTop: 12,
                            padding: 12,
                            backgroundColor: copied ? "#10b981" : "#0f172a",
                            color: "#fff",
                            border: "none",
                            borderRadius: 8,
                            cursor: "pointer",
                            fontWeight: "bold"
                        }}
                    >
                        {copied ? "Copied to Clipboard!" : "Copy Address"}
                    </button>

                    <p style={{ fontSize: 12, color: "#64748b", marginTop: 12, textAlign: "center" }}>
                        ⚠️ Only send assets on <b>{selectedNet.label}</b>. Waiting for blockchain confirmation...
                    </p>
                </>
            )}
        </div>
    );
}
{
    async function getDepositsByUser(userId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query(
            "SELECT tx_hash, chain, asset, amount, swept, created_at FROM deposit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20",
            [userId]
        );
        return res.rows;
    } else {
        return await MongoDepositLog.find({ userId })
            .sort({ createdAt: -1 })
            .limit(20)
            .lean();
    }
}

}
{
    const express = require("express");
const db = require("./db");
const walletService = require("./walletService");

const router = express.Router();

// Supported networks & official token metadata for the checkout UI
const SUPPORTED_ASSETS = [
    { id: "usdt-trc20", label: "USDT (TRC-20)", chain: "tron", symbol: "USDT", networkName: "Tron (TRC20)", minDeposit: 5 },
    { id: "usdt-bep20", label: "USDT (BEP-20)", chain: "evm", networkName: "BNB Smart Chain (BEP20)", symbol: "USDT", minDeposit: 5 },
    { id: "usdt-erc20", label: "USDT (ERC-20)", chain: "evm", networkName: "Ethereum (ERC20)", symbol: "USDT", minDeposit: 20 },
    { id: "usdc-sol", label: "USDC (Solana)", chain: "solana", networkName: "Solana (SPL)", symbol: "USDC", minDeposit: 5 },
    { id: "sol-native", label: "Solana (SOL)", chain: "solana", networkName: "Solana", symbol: "SOL", minDeposit: 0.05 },
    { id: "bnb-native", label: "BNB (Smart Chain)", chain: "evm", networkName: "BNB Smart Chain", symbol: "BNB", minDeposit: 0.01 }
];

/**
 * 1. Initialize Checkout Session for the logged-in user
 * GET /api/checkout/session?userId=user_123
 */
router.get("/session", async (req, res) => {
    try {
        const userId = req.user?.id || req.query.userId;
        if (!userId) return res.status(400).json({ error: "userId is required" });

        let wallet = await db.getUserWallets(userId);
        if (!wallet) {
            const generated = await walletService.createAllWallets();
            wallet = await db.saveUserWallets(userId, generated);
        }

        res.json({
            userId,
            addresses: {
                evm: wallet.evm.address,
                tron: wallet.tron.address,
                solana: wallet.solana.address
            },
            supportedAssets: SUPPORTED_ASSETS
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 2. Poll Recent Deposits for Live Checkout Confirmation
 * GET /api/checkout/status?userId=user_123
 */
router.get("/status", async (req, res) => {
    try {
        const userId = req.user?.id || req.query.userId;
        if (!userId) return res.status(400).json({ error: "userId is required" });

        const deposits = await db.getDepositsByUser(userId);
        res.json({ userId, deposits });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;

}
{
    import React, { useState, useEffect } from "react";
import { QRCodeSVG } from "qrcode.react";

export default function CryptoCheckout({ userId, apiBaseUrl = "https://yourdomain.com" }) {
    const [session, setSession] = useState(null);
    const [selectedAsset, setSelectedAsset] = useState(null);
    const [deposits, setDeposits] = useState([]);
    const [copied, setCopied] = useState(false);

    // 1. Load user's deposit addresses and supported networks
    useEffect(() => {
        async function fetchSession() {
            const res = await fetch(`${apiBaseUrl}/api/checkout/session?userId=${userId}`);
            const data = await res.json();
            setSession(data);
            if (data.supportedAssets?.length > 0) {
                setSelectedAsset(data.supportedAssets[0]); // Default to USDT TRC-20
            }
        }
        fetchSession();
    }, [userId, apiBaseUrl]);

    // 2. Poll every 8 seconds for incoming webhook-confirmed deposits
    useEffect(() => {
        if (!userId) return;
        const interval = setInterval(async () => {
            const res = await fetch(`${apiBaseUrl}/api/checkout/status?userId=${userId}`);
            const data = await res.json();
            if (data.deposits) setDeposits(data.deposits);
        }, 8000);

        return () => clearInterval(interval);
    }, [userId, apiBaseUrl]);

    if (!session || !selectedAsset) {
        return <div className="p-6 text-center">Loading crypto deposit addresses...</div>;
    }

    const activeAddress = session.addresses[selectedAsset.chain];

    const handleCopy = () => {
        navigator.clipboard.writeText(activeAddress);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
    };

    return (
        <div className="max-w-md mx-auto p-6 bg-white rounded-2xl shadow-lg border border-gray-100">
            <h2 className="text-xl font-bold text-gray-900 mb-1">Deposit Crypto</h2>
            <p className="text-sm text-gray-500 mb-4">Select a network and send funds to your dedicated address.</p>

            {/* Network / Asset Selector */}
            <label className="block text-xs font-semibold uppercase text-gray-500 mb-1">Select Coin & Network</label>
            <select
                className="w-full p-3 mb-5 border border-gray-300 rounded-xl bg-gray-50 font-medium"
                value={selectedAsset.id}
                onChange={(e) => {
                    const found = session.supportedAssets.find((a) => a.id === e.target.value);
                    setSelectedAsset(found);
                }}
            >
                {session.supportedAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                        {asset.label} — {asset.networkName}
                    </option>
                ))}
            </select>

            {/* QR Code Display */}
            <div className="flex flex-col items-center justify-center p-5 bg-gray-50 rounded-xl border border-gray-200 mb-4">
                <QRCodeSVG value={activeAddress} size={180} level="H" />
                <span className="mt-3 text-xs font-medium text-gray-600">
                    Scan with Trust Wallet, MetaMask, Binance, or Phantom
                </span>
            </div>

            {/* Copyable Address Box */}
            <div className="mb-4">
                <label className="block text-xs font-semibold uppercase text-gray-500 mb-1">
                    Your {selectedAsset.networkName} Address
                </label>
                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        readOnly
                        value={activeAddress}
                        className="w-full p-2.5 text-xs font-mono bg-gray-100 border border-gray-300 rounded-lg"
                    />
                    <button
                        onClick={handleCopy}
                        className="px-4 py-2.5 bg-blue-600 text-white text-xs font-semibold rounded-lg hover:bg-blue-700"
                    >
                        {copied ? "Copied!" : "Copy"}
                    </button>
                </div>
            </div>

            {/* Network Warning Banner */}
            <div className="p-3 mb-5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                ⚠️ Send only <strong>{selectedAsset.symbol}</strong> via the <strong>{selectedAsset.networkName}</strong> network. Minimum deposit: <strong>{selectedAsset.minDeposit} {selectedAsset.symbol}</strong>.
            </div>

            {/* Live Deposit Confirmation Feed */}
            <div>
                <h3 className="text-xs font-semibold uppercase text-gray-500 mb-2">Recent Deposits</h3>
                {deposits.length === 0 ? (
                    <p className="text-xs text-gray-400 italic">Waiting for incoming blockchain transaction...</p>
                ) : (
                    <ul className="space-y-2">
                        {deposits.map((dep) => (
                            <li key={dep.txHash || dep.tx_hash} className="p-2.5 bg-green-50 border border-green-200 rounded-lg flex justify-between items-center text-xs">
                                <span className="font-semibold text-green-800">
                                    +{dep.amount} {dep.asset} ({dep.chain.toUpperCase()})
                                </span>
                                <span className="px-2 py-0.5 bg-green-600 text-white rounded-full text-[10px]">
                                    Confirmed
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

}
{
    async function registerAddressWithAlchemy(newEvmAddress) {
    if (!process.env.ALCHEMY_NOTIFY_TOKEN || !process.env.ALCHEMY_WEBHOOK_ID) return;
    await fetch("https://alchemy.com", {
        method: "PATCH",
        headers: {
            "Content-Type": "application/json",
            "X-Alchemy-Token": process.env.ALCHEMY_NOTIFY_TOKEN
        },
        body: JSON.stringify({
            webhook_id: process.env.ALCHEMY_WEBHOOK_ID,
            addresses_to_add: [newEvmAddress],
            addresses_to_remove: []
        })
    });
}

}
async function registerAddressWithHelius(newSolanaAddress) {
    if (!process.env.HELIUS_API_KEY || !process.env.HELIUS_WEBHOOK_ID) return;
    // Fetch existing addresses first so you append without overwriting
    const getRes = await fetch(
        `https://helius.xyz{process.env.HELIUS_WEBHOOK_ID}?api-key=${process.env.HELIUS_API_KEY}`
    );
    const existing = await getRes.json();
    const updatedAddresses = Array.from(new Set([...(existing.accountAddresses || []), newSolanaAddress]));

    await fetch(
        `https://helius.xyz{process.env.HELIUS_WEBHOOK_ID}?api-key=${process.env.HELIUS_API_KEY}`,
        {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                webhookURL: existing.webhookURL,
                transactionTypes: ["TRANSFER"],
                accountAddresses: updatedAddresses,
                webhookType: "enhanced",
                authHeader: process.env.HELIUS_AUTH_HEADER
            })
        }
    );
}

}
{
    const { TronWeb } = require("tronweb");
const db = require("./db");
const walletService = require("./walletService");
const ninja = require("./ninjaRobot");

const USDT_TRC20_CONTRACT = process.env.TRON_USDT_CONTRACT || "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const TRON_RPC = process.env.TRON_RPC_URL || "https://trongrid.io";
const TRON_API_KEY = process.env.TRON_API_KEY || "";

class TronDepositWatcher {
    constructor() {
        this.tronWeb = new TronWeb({
            fullHost: TRON_RPC,
            headers: TRON_API_KEY ? { "TRON-PRO-API-KEY": TRON_API_KEY } : {}
        });
        this.lastProcessedTimestamp = Date.now() - 60000; // Look back 1 minute on boot
        this.userAddressMap = new Map(); // base58Address -> userWalletRecord
        this.isRunning = false;
    }

    /**
     * Refresh in-memory map of all user Tron addresses for instant O(1) lookup
     */
    async syncUserAddresses() {
        const users = await db.getAllWallets();
        this.userAddressMap.clear();
        for (const u of users) {
            if (u.tron?.address) {
                this.userAddressMap.set(u.tron.address, u);
            }
        }
    }

    /**
     * Query TronGrid API for recent TRC-20 USDT Transfer events
     */
    async pollTrc20Transfers() {
        try {
            await this.syncUserAddresses();
            if (this.userAddressMap.size === 0) return;

            const url = `${TRON_RPC}/v1/contracts/${USDT_TRC20_CONTRACT}/events?event_name=Transfer&only_confirmed=true&min_block_timestamp=${this.lastProcessedTimestamp}&limit=200`;

            const headers = { Accept: "application/json" };
            if (TRON_API_KEY) headers["TRON-PRO-API-KEY"] = TRON_API_KEY;

            const response = await fetch(url, { headers });
            if (!response.ok) {
                throw new Error(`TronGrid HTTP ${response.status}: ${response.statusText}`);
            }

            const json = await response.json();
            const events = json.data || [];

            let maxTimestamp = this.lastProcessedTimestamp;

            for (const ev of events) {
                if (ev.block_timestamp > maxTimestamp) {
                    maxTimestamp = ev.block_timestamp;
                }

                // TronGrid returns hex address (41...) in result.to -> convert to Base58 (T...)
                const hexToAddress = ev.result?.to;
                if (!hexToAddress) continue;

                const base58To = this.tronWeb.address.fromHex(hexToAddress);
                const matchedUser = this.userAddressMap.get(base58To);

                if (!matchedUser) continue;

                const txHash = ev.transaction_id;
                const rawAmount = Number(ev.result?.value || 0);
                const amountUsdt = (rawAmount / 1e6).toString(); // TRC-20 USDT uses 6 decimals

                if (parseFloat(amountUsdt) < 1) continue; // Ignore dust < 1 USDT

                ninja.log("OK", "TRON_WATCHER", `Confirmed ${amountUsdt} TRC20-USDT deposit for ${matchedUser.userId} (TX: ${txHash})`);

                // Save deposit idempotently (unique txHash prevents double-crediting)
                await db.recordDeposit(txHash, matchedUser.userId, "tron", "USDT", amountUsdt);

                // Trigger instant auto-sweep to Master Tron Cold Wallet
                const sweepJob = async () => {
                    const sweepTxId = await walletService.sweepTrc20Token(
                        matchedUser.tron.encryptedPrivateKey,
                        USDT_TRC20_CONTRACT,
                        process.env.MASTER_TRON_ADDRESS
                    );
                    await db.markDepositSwept(txHash, sweepTxId);
                    ninja.log("OK", "TRON_SWEEP", `Swept ${amountUsdt} USDT to Master Tron Wallet: ${sweepTxId}`);
                };

                await ninja.executeWithAutoFix("SWEEP_TRON_USDT", sweepJob, {
                    userId: matchedUser.userId,
                    chain: "tron",
                    asset: "USDT",
                    run: sweepJob
                });
            }

            // Advance cursor slightly past the latest processed block timestamp
            if (events.length > 0) {
                this.lastProcessedTimestamp = maxTimestamp + 1;
            }
        } catch (err) {
            ninja.log("WARN", "TRON_WATCHER", `TronGrid poll issue: ${err.message}`);
        }
    }

    /**
     * Start polling TronGrid every 6 seconds (Tron block time is 3 seconds)
     */
    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        ninja.log("OK", "TRON_BOOT", `Tron TRC-20 Watcher active on contract ${USDT_TRC20_CONTRACT}`);

        this.pollTrc20Transfers();
        setInterval(() => this.pollTrc20Transfers(), 6000);
    }
}

module.exports = new TronDepositWatcher();

}
{
    const { TronWeb } = require("tronweb");
const db = require("./db");
const walletService = require("./walletService");
const ninja = require("./ninjaRobot");

const USDT_TRC20_CONTRACT = process.env.TRON_USDT_CONTRACT || "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const TRON_RPC = process.env.TRON_RPC_URL || "https://trongrid.io";
const TRON_API_KEY = process.env.TRON_API_KEY || "";

class TronDepositWatcher {
    constructor() {
        this.tronWeb = new TronWeb({
            fullHost: TRON_RPC,
            headers: TRON_API_KEY ? { "TRON-PRO-API-KEY": TRON_API_KEY } : {}
        });
        this.lastProcessedTimestamp = Date.now() - 60000; // Look back 1 minute on boot
        this.userAddressMap = new Map(); // base58Address -> userWalletRecord
        this.isRunning = false;
    }

    /**
     * Refresh in-memory map of all user Tron addresses for instant O(1) lookup
     */
    async syncUserAddresses() {
        const users = await db.getAllWallets();
        this.userAddressMap.clear();
        for (const u of users) {
            if (u.tron?.address) {
                this.userAddressMap.set(u.tron.address, u);
            }
        }
    }

    /**
     * Query TronGrid API for recent TRC-20 USDT Transfer events
     */
    async pollTrc20Transfers() {
        try {
            await this.syncUserAddresses();
            if (this.userAddressMap.size === 0) return;

            const url = `${TRON_RPC}/v1/contracts/${USDT_TRC20_CONTRACT}/events?event_name=Transfer&only_confirmed=true&min_block_timestamp=${this.lastProcessedTimestamp}&limit=200`;

            const headers = { Accept: "application/json" };
            if (TRON_API_KEY) headers["TRON-PRO-API-KEY"] = TRON_API_KEY;

            const response = await fetch(url, { headers });
            if (!response.ok) {
                throw new Error(`TronGrid HTTP ${response.status}: ${response.statusText}`);
            }

            const json = await response.json();
            const events = json.data || [];

            let maxTimestamp = this.lastProcessedTimestamp;

            for (const ev of events) {
                if (ev.block_timestamp > maxTimestamp) {
                    maxTimestamp = ev.block_timestamp;
                }

                // TronGrid returns hex address (41...) in result.to -> convert to Base58 (T...)
                const hexToAddress = ev.result?.to;
                if (!hexToAddress) continue;

                const base58To = this.tronWeb.address.fromHex(hexToAddress);
                const matchedUser = this.userAddressMap.get(base58To);

                if (!matchedUser) continue;

                const txHash = ev.transaction_id;
                const rawAmount = Number(ev.result?.value || 0);
                const amountUsdt = (rawAmount / 1e6).toString(); // TRC-20 USDT uses 6 decimals

                if (parseFloat(amountUsdt) < 1) continue; // Ignore dust < 1 USDT

                ninja.log("OK", "TRON_WATCHER", `Confirmed ${amountUsdt} TRC20-USDT deposit for ${matchedUser.userId} (TX: ${txHash})`);

                // Save deposit idempotently (unique txHash prevents double-crediting)
                await db.recordDeposit(txHash, matchedUser.userId, "tron", "USDT", amountUsdt);

                // Trigger instant auto-sweep to Master Tron Cold Wallet
                const sweepJob = async () => {
                    const sweepTxId = await walletService.sweepTrc20Token(
                        matchedUser.tron.encryptedPrivateKey,
                        USDT_TRC20_CONTRACT,
                        process.env.MASTER_TRON_ADDRESS
                    );
                    await db.markDepositSwept(txHash, sweepTxId);
                    ninja.log("OK", "TRON_SWEEP", `Swept ${amountUsdt} USDT to Master Tron Wallet: ${sweepTxId}`);
                };

                await ninja.executeWithAutoFix("SWEEP_TRON_USDT", sweepJob, {
                    userId: matchedUser.userId,
                    chain: "tron",
                    asset: "USDT",
                    run: sweepJob
                });
            }

            // Advance cursor slightly past the latest processed block timestamp
            if (events.length > 0) {
                this.lastProcessedTimestamp = maxTimestamp + 1;
            }
        } catch (err) {
            ninja.log("WARN", "TRON_WATCHER", `TronGrid poll issue: ${err.message}`);
        }
    }

    /**
     * Start polling TronGrid every 6 seconds (Tron block time is 3 seconds)
     */
    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        ninja.log("OK", "TRON_BOOT", `Tron TRC-20 Watcher active on contract ${USDT_TRC20_CONTRACT}`);

        this.pollTrc20Transfers();
        setInterval(() => this.pollTrc20Transfers(), 6000);
    }
}

module.exports = new TronDepositWatcher();

}
{
    const tronWatcher = require("./tronWatcher");

// Inside async function start():
async function start() {
    await db.initDatabase();
    ninja.start();
    tronWatcher.start(); // <-- Starts real-time Tron TRC-20 deposit monitoring & sweeping

    const port = process.env.PORT || 3000;
    app.listen(port, () => {
        ninja.log("OK", "SERVER", `Secure Crypto Wallet API & Webhooks listening on port ${port}`);
    });
}

}
{
    // ============================================================================
// CUSTOMER LEDGER & AUDIT TRAIL SCHEMAS (MONGODB)
// ============================================================================
const userBalanceSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true, index: true },
    usdtBalance: { type: Number, default: 0, min: 0 },
    updatedAt: { type: Date, default: Date.now }
});

const ledgerTxSchema = new mongoose.Schema({
    userId: { type: String, required: true, index: true },
    type: { type: String, enum: ["DEPOSIT", "WITHDRAWAL", "ADMIN_CREDIT", "ADMIN_DEBIT"], required: true },
    amount: { type: Number, required: true },
    balanceBefore: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    reference: { type: String, default: "" }, // txHash or admin reason
    performedBy: { type: String, default: "SYSTEM" },
    createdAt: { type: Date, default: Date.now }
});

const MongoUserBalance = mongoose.model("UserBalance", userBalanceSchema);
const MongoLedgerTx = mongoose.model("LedgerTx", ledgerTxSchema);

// Add these tables inside initDatabase() under the PostgreSQL branch:
/*
CREATE TABLE IF NOT EXISTS user_balances (
    user_id VARCHAR(128) PRIMARY KEY,
    usdt_balance NUMERIC(18, 6) NOT NULL DEFAULT 0 CHECK (usdt_balance >= 0),
    updated_at TIMESTAMP DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ledger_transactions (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    tx_type VARCHAR(32) NOT NULL,
    amount NUMERIC(18, 6) NOT NULL,
    balance_before NUMERIC(18, 6) NOT NULL,
    balance_after NUMERIC(18, 6) NOT NULL,
    reference TEXT,
    performed_by VARCHAR(128) DEFAULT 'SYSTEM',
    created_at TIMESTAMP DEFAULT NOW()
);
*/

// ============================================================================
// ATOMIC CREDIT & DEBIT FUNCTIONS (PREVENTS NEGATIVE BALANCES & RACE CONDITIONS)
// ============================================================================

async function getCustomerBalance(userId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query("SELECT usdt_balance FROM user_balances WHERE user_id = $1", [userId]);
        return res.rows.length ? parseFloat(res.rows.usdt_balance) : 0;
    } else {
        const doc = await MongoUserBalance.findOne({ userId }).lean();
        return doc ? doc.usdtBalance : 0;
    }
}

async function adjustCustomerBalance({ userId, type, amount, reference = "", performedBy = "ADMIN" }) {
    const numericAmount = parseFloat(amount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
        throw new Error("Amount must be greater than 0");
    }

    const isDebit = type === "ADMIN_DEBIT" || type === "WITHDRAWAL";

    if (process.env.DB_TYPE === "postgres") {
        const client = await pgPool.connect();
        try {
            await client.query("BEGIN");
            await client.query(
                "INSERT INTO user_balances (user_id, usdt_balance) VALUES ($1, 0) ON CONFLICT (user_id) DO NOTHING",
                [userId]
            );
            const balRes = await client.query(
                "SELECT usdt_balance FROM user_balances WHERE user_id = $1 FOR UPDATE",
                [userId]
            );
            const balanceBefore = parseFloat(balRes.rows.usdt_balance);

            if (isDebit && balanceBefore < numericAmount) {
                throw new Error(`Insufficient balance (${balanceBefore} USDT available)`);
            }

            const balanceAfter = isDebit
                ? Number((balanceBefore - numericAmount).toFixed(6))
                : Number((balanceBefore + numericAmount).toFixed(6));

            await client.query(
                "UPDATE user_balances SET usdt_balance = $1, updated_at = NOW() WHERE user_id = $2",
                [balanceAfter, userId]
            );

            await client.query(
                `INSERT INTO ledger_transactions (user_id, tx_type, amount, balance_before, balance_after, reference, performed_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [userId, type, numericAmount, balanceBefore, balanceAfter, reference, performedBy]
            );

            await client.query("COMMIT");
            return { userId, type, amount: numericAmount, balanceBefore, balanceAfter };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    } else {
        // Atomic MongoDB update (guards against negative balance on debit)
        const filter = isDebit ? { userId, usdtBalance: { $gte: numericAmount } } : { userId };
        const delta = isDebit ? -numericAmount : numericAmount;

        const updated = await MongoUserBalance.findOneAndUpdate(
            filter,
            { $inc: { usdtBalance: delta }, $set: { updatedAt: new Date() } },
            { new: true, upsert: !isDebit }
        );

        if (!updated) {
            throw new Error("Insufficient customer balance or user not found");
        }

        const balanceAfter = Number(updated.usdtBalance.toFixed(6));
        const balanceBefore = Number((balanceAfter - delta).toFixed(6));

        await MongoLedgerTx.create({
            userId,
            type,
            amount: numericAmount,
            balanceBefore,
            balanceAfter,
            reference,
            performedBy
        });

        return { userId, type, amount: numericAmount, balanceBefore, balanceAfter };
    }
}

async function getAdminOverviewStats() {
    if (process.env.DB_TYPE === "postgres") {
        const [usersRes, depositsRes, balancesRes, ledgerRes] = await Promise.all([
            pgPool.query("SELECT COUNT(*) FROM user_wallets"),
            pgPool.query("SELECT COALESCE(SUM(CAST(amount AS NUMERIC)), 0) AS total, COUNT(*) AS count FROM deposit_logs WHERE swept = TRUE"),
            pgPool.query("SELECT user_id, usdt_balance FROM user_balances ORDER BY usdt_balance DESC LIMIT 100"),
            pgPool.query("SELECT * FROM ledger_transactions ORDER BY created_at DESC LIMIT 50")
        ]);
        return {
            totalUsers: Number(usersRes.rows.count),
            totalSweptVolume: Number(depositsRes.rows.total),
            totalSweptCount: Number(depositsRes.rows.count),
            customerBalances: balancesRes.rows,
            recentLedger: ledgerRes.rows
        };
    } else {
        const [totalUsers, deposits, customerBalances, recentLedger] = await Promise.all([
            MongoWallet.countDocuments(),
            MongoDepositLog.find({ swept: true }).lean(),
            MongoUserBalance.find({}).sort({ usdtBalance: -1 }).limit(100).lean(),
            MongoLedgerTx.find({}).sort({ createdAt: -1 }).limit(50).lean()
        ]);

        const totalSweptVolume = deposits.reduce((sum, d) => sum + parseFloat(d.amount || 0), 0);
        return {
            totalUsers,
            totalSweptVolume: Number(totalSweptVolume.toFixed(2)),
            totalSweptCount: deposits.length,
            customerBalances,
            recentLedger
        };
    }
}

}
{
    const express = require("express");
const { Wallet } = require("ethers");
const bs58 = require("bs58").default || require("bs58");
const { Keypair } = require("@solana/web3.js");
const db = require("./db");
const walletService = require("./walletService");
const ninja = require("./ninjaRobot");

const router = express.Router();

/**
 * 1. Full Admin Dashboard Overview (Stats, Gas Tanks, Ninja Queue, Ledger)
 * GET /api/admin/overview
 */
router.get("/overview", async (req, res) => {
    try {
        const stats = await db.getAdminOverviewStats();

        // Fetch live Gas Tank balances
        const gasTanks = {};
        if (process.env.GAS_TANK_EVM_ENCRYPTED_KEY) {
            const evmAddr = new Wallet(walletService.decryptPrivateKey(process.env.GAS_TANK_EVM_ENCRYPTED_KEY)).address;
            const [eth, bsc, pol] = await Promise.all([
                walletService.getEvmNativeBalance(evmAddr, "ethereum"),
                walletService.getEvmNativeBalance(evmAddr, "bsc"),
                walletService.getEvmNativeBalance(evmAddr, "polygon")
            ]);
            gasTanks.evm = { address: evmAddr, eth: eth.balance, bsc: bsc.balance, polygon: pol.balance };
        }

        if (process.env.GAS_TANK_SOLANA_ENCRYPTED_KEY) {
            const solKp = Keypair.fromSecretKey(
                bs58.decode(walletService.decryptPrivateKey(process.env.GAS_TANK_SOLANA_ENCRYPTED_KEY))
            );
            const solAddr = solKp.publicKey.toBase58();
            const solBal = await walletService.getSolanaNativeBalance(solAddr);
            gasTanks.solana = { address: solAddr, sol: solBal };
        }

        res.json({
            ...stats,
            gasTanks,
            ninjaRetryQueueCount: ninja.failedSweepQueue.length,
            ninjaRetryQueue: ninja.failedSweepQueue.map((j) => ({
                userId: j.userId,
                chain: j.chain,
                asset: j.asset,
                attempts: j.attempts
            }))
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 2. Search Customer Profile, Wallets & Ledger Balance
 * GET /api/admin/customers/:userId
 */
router.get("/customers/:userId", async (req, res) => {
    try {
        const { userId } = req.params;
        const [wallets, balance, deposits] = await Promise.all([
            db.getUserWallets(userId),
            db.getCustomerBalance(userId),
            db.getDepositsByUser(userId)
        ]);

        if (!wallets) return res.status(404).json({ error: "Customer not found" });

        res.json({
            userId,
            usdtBalance: balance,
            addresses: {
                evm: wallets.evm.address,
                tron: wallets.tron.address,
                solana: wallets.solana.address
            },
            deposits
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 3. Credit or Debit a Customer's Balance (With Mandatory Reason & Admin Audit Log)
 * POST /api/admin/customers/:userId/adjust-balance
 * Body: { "action": "CREDIT" | "DEBIT", "amount": 50.00, "reason": "Manual bonus / Refund", "adminId": "admin_01" }
 */
router.post("/customers/:userId/adjust-balance", async (req, res) => {
    try {
        const { userId } = req.params;
        const { action, amount, reason, adminId } = req.body;

        if (!["CREDIT", "DEBIT"].includes(action)) {
            return res.status(400).json({ error: "action must be CREDIT or DEBIT" });
        }
        if (!reason || reason.trim().length < 3) {
            return res.status(400).json({ error: "Audit reason is required (min 3 characters)" });
        }

        const type = action === "CREDIT" ? "ADMIN_CREDIT" : "ADMIN_DEBIT";
        const result = await db.adjustCustomerBalance({
            userId,
            type,
            amount,
            reference: reason.trim(),
            performedBy: adminId || "ADMIN"
        });

        ninja.log("OK", "ADMIN_LEDGER", `${type} ${amount} USDT for ${userId} (Reason: ${reason})`);
        res.json({ success: true, ledgerUpdate: result });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

/**
 * 4. Force Ninja Robot to Retry Failed Sweeps Immediately
 * POST /api/admin/ninja/retry-now
 */
router.post("/ninja/retry-now", async (req, res) => {
    try {
        await ninja.processRetryQueue();
        res.json({ success: true, remainingQueue: ninja.failedSweepQueue.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;

}
}
{
    const adminRoutes = require("./adminRoutes");
app.use("/api/admin", requireInternalAuth, adminRoutes);

}
{
    import React, { useState, useEffect } from "react";

export default function AdminDashboard({ adminApiProxyUrl = "/api/admin-proxy" }) {
    const [overview, setOverview] = useState(null);
    const [targetUserId, setTargetUserId] = useState("");
    const [action, setAction] = useState("CREDIT");
    const [amount, setAmount] = useState("");
    const [reason, setReason] = useState("");
    const [statusMsg, setStatusMsg] = useState(null);
    const [loading, setLoading] = useState(false);

    async function loadOverview() {
        const res = await fetch(`${adminApiProxyUrl}/overview`);
        const data = await res.json();
        setOverview(data);
    }

    useEffect(() => {
        loadOverview();
        const timer = setInterval(loadOverview, 15000);
        return () => clearInterval(timer);
    }, []);

    async function handleBalanceAdjustment(e) {
        e.preventDefault();
        setLoading(true);
        setStatusMsg(null);

        try {
            const res = await fetch(`${adminApiProxyUrl}/customers/${encodeURIComponent(targetUserId)}/adjust-balance`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action,
                    amount: parseFloat(amount),
                    reason,
                    adminId: "super_admin"
                })
            });
            const data = await res.json();

            if (!res.ok) throw new Error(data.error || "Failed to update balance");

            setStatusMsg({
                type: "success",
                text: `Success! ${targetUserId} balance updated: ${data.ledgerUpdate.balanceBefore} → ${data.ledgerUpdate.balanceAfter} USDT`
            });
            setAmount("");
            setReason("");
            loadOverview();
        } catch (err) {
            setStatusMsg({ type: "error", text: err.message });
        } finally {
            setLoading(false);
        }
    }

    async function triggerNinjaRetry() {
        await fetch(`${adminApiProxyUrl}/ninja/retry-now`, { method: "POST" });
        loadOverview();
    }

    if (!overview) return <div className="p-8 text-gray-600">Loading Admin Treasury & Ninja Telemetry...</div>;

    return (
        <div className="max-w-6xl mx-auto p-6 space-y-6">
            <div className="flex justify-between items-center">
                <h1 className="text-2xl font-bold text-gray-900">Treasury & Customer Ledger Admin</h1>
                <button
                    onClick={triggerNinjaRetry}
                    className="px-4 py-2 bg-gray-900 text-white text-sm font-semibold rounded-xl hover:bg-gray-800"
                >
                    🥷 Run Ninja Retry Queue ({overview.ninjaRetryQueueCount})
                </button>
            </div>

            {/* Top Metric Cards */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="p-5 bg-white rounded-2xl border shadow-sm">
                    <p className="text-xs uppercase text-gray-500 font-semibold">Total Wallets</p>
                    <p className="text-2xl font-bold mt-1">{overview.totalUsers}</p>
                </div>
                <div className="p-5 bg-white rounded-2xl border shadow-sm">
                    <p className="text-xs uppercase text-gray-500 font-semibold">Total Swept Volume</p>
                    <p className="text-2xl font-bold text-green-600 mt-1">${overview.totalSweptVolume.toLocaleString()}</p>
                </div>
                <div className="p-5 bg-white rounded-2xl border shadow-sm">
                    <p className="text-xs uppercase text-gray-500 font-semibold">EVM Gas Tank</p>
                    <p className="text-xs font-mono mt-1">
                        ETH: {Number(overview.gasTanks?.evm?.eth || 0).toFixed(4)} | BNB: {Number(overview.gasTanks?.evm?.bsc || 0).toFixed(4)}
                    </p>
                </div>
                <div className="p-5 bg-white rounded-2xl border shadow-sm">
                    <p className="text-xs uppercase text-gray-500 font-semibold">Solana Gas Tank</p>
                    <p className="text-xs font-mono mt-1">
                        SOL: {Number(overview.gasTanks?.solana?.sol || 0).toFixed(4)} SOL
                    </p>
                </div>
            </div>

            {/* Credit / Debit Customer Balance Form */}
            <div className="p-6 bg-white rounded-2xl border shadow-sm">
                <h2 className="text-lg font-bold text-gray-900 mb-4">Credit or Debit Customer Balance</h2>
                <form onSubmit={handleBalanceAdjustment} className="grid grid-cols-1 md:grid-cols-5 gap-3">
                    <input
                        type="text"
                        placeholder="Customer User ID"
                        value={targetUserId}
                        onChange={(e) => setTargetUserId(e.target.value)}
                        required
                        className="p-2.5 border rounded-xl text-sm"
                    />
                    <select
                        value={action}
                        onChange={(e) => setAction(e.target.value)}
                        className="p-2.5 border rounded-xl text-sm font-semibold"
                    >
                        <option value="CREDIT">+ CREDIT (Add USDT)</option>
                        <option value="DEBIT">- DEBIT (Deduct USDT)</option>
                    </select>
                    <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        placeholder="Amount (USDT)"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        required
                        className="p-2.5 border rounded-xl text-sm"
                    />
                    <input
                        type="text"
                        placeholder="Audit Reason (Required)"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        required
                        className="p-2.5 border rounded-xl text-sm"
                    />
                    <button
                        type="submit"
                        disabled={loading}
                        className={`p-2.5 rounded-xl text-white text-sm font-semibold ${
                            action === "CREDIT" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"
                        }`}
                    >
                        {loading ? "Processing..." : `Confirm ${action}`}
                    </button>
                </form>

                {statusMsg && (
                    <div
                        className={`mt-3 p-3 rounded-xl text-xs font-medium ${
                            statusMsg.type === "success" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"
                        }`}
                    >
                        {statusMsg.text}
                    </div>
                )}
            </div>

            {/* Audit Trail Ledger Table */}
            <div className="p-6 bg-white rounded-2xl border shadow-sm overflow-x-auto">
                <h2 className="text-lg font-bold text-gray-900 mb-4">Recent Ledger Audit Trail</h2>
                <table className="w-full text-left text-xs">
                    <thead>
                        <tr className="border-b text-gray-500 uppercase">
                            <th className="py-2">User ID</th>
                            <th className="py-2">Type</th>
                            <th className="py-2">Amount</th>
                            <th className="py-2">Before → After</th>
                            <th className="py-2">Reason / Reference</th>
                            <th className="py-2">Admin</th>
                        </tr>
                    </thead>
                    <tbody>
                        {(overview.recentLedger || []).map((tx, idx) => (
                            <tr key={tx._id || tx.id || idx} className="border-b last:border-0">
                                <td className="py-2.5 font-mono">{tx.userId || tx.user_id}</td>
                                <td className="py-2.5 font-semibold">{tx.type || tx.tx_type}</td>
                                <td className="py-2.5 font-bold">${tx.amount}</td>
                                <td className="py-2.5 font-mono">
                                    ${tx.balanceBefore ?? tx.balance_before} → ${tx.balanceAfter ?? tx.balance_after}
                                </td>
                                <td className="py-2.5 text-gray-600">{tx.reference}</td>
                                <td className="py-2.5">{tx.performedBy || tx.performed_by}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

}
{
    # Payout Hot Wallet Keys (Encrypted via walletService.encryptPrivateKey())
PAYOUT_EVM_ENCRYPTED_KEY=iv:authTag:encryptedHex
PAYOUT_TRON_ENCRYPTED_KEY=iv:authTag:encryptedHex
PAYOUT_SOLANA_ENCRYPTED_KEY=iv:authTag:encryptedHex

# Withdrawal Settings
MIN_WITHDRAWAL_USDT=10
WITHDRAWAL_FEE_USDT=1

}
{
    // ============================================================================
// WITHDRAWAL REQUEST SCHEMA (MONGODB)
// ============================================================================
const withdrawalSchema = new mongoose.Schema({
    withdrawalId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    chain: { type: String, enum: ["tron", "bsc", "ethereum", "polygon", "solana"], required: true },
    asset: { type: String, default: "USDT" },
    toAddress: { type: String, required: true },
    grossAmount: { type: Number, required: true }, // Total deducted from user
    feeAmount: { type: Number, required: true },   // Platform withdrawal fee
    netAmount: { type: Number, required: true },   // Exact amount sent on-chain
    status: {
        type: String,
        enum: ["PENDING", "PROCESSING", "COMPLETED", "REJECTED", "FAILED"],
        default: "PENDING",
        index: true
    },
    txHash: { type: String, default: null },
    adminNote: { type: String, default: "" },
    reviewedBy: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

const MongoWithdrawal = mongoose.model("Withdrawal", withdrawalSchema);

// Add this table inside initDatabase() under the PostgreSQL branch:
/*
CREATE TABLE IF NOT EXISTS withdrawal_requests (
    withdrawal_id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    chain VARCHAR(32) NOT NULL,
    asset VARCHAR(16) DEFAULT 'USDT',
    to_address VARCHAR(128) NOT NULL,
    gross_amount NUMERIC(18, 6) NOT NULL,
    fee_amount NUMERIC(18, 6) NOT NULL,
    net_amount NUMERIC(18, 6) NOT NULL,
    status VARCHAR(24) DEFAULT 'PENDING',
    tx_hash VARCHAR(128),
    admin_note TEXT,
    reviewed_by VARCHAR(128),
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);
*/

// ============================================================================
// WITHDRAWAL DATABASE OPERATIONS
// ============================================================================

async function createWithdrawalRequest({ userId, chain, asset = "USDT", toAddress, grossAmount, feeAmount }) {
    const netAmount = Number((grossAmount - feeAmount).toFixed(6));
    if (netAmount <= 0) throw new Error("Net withdrawal amount must be greater than 0");

    const withdrawalId = `WD_${Date.now()}_${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

    // 1. Atomically debit user's ledger balance first (throws if insufficient funds)
    await adjustCustomerBalance({
        userId,
        type: "WITHDRAWAL",
        amount: grossAmount,
        reference: `Withdrawal Lock (${withdrawalId}) -> ${toAddress}`,
        performedBy: "CUSTOMER"
    });

    // 2. Record PENDING withdrawal ticket
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `INSERT INTO withdrawal_requests 
            (withdrawal_id, user_id, chain, asset, to_address, gross_amount, fee_amount, net_amount, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')`,
            [withdrawalId, userId, chain, asset, toAddress, grossAmount, feeAmount, netAmount]
        );
    } else {
        await MongoWithdrawal.create({
            withdrawalId,
            userId,
            chain,
            asset,
            toAddress,
            grossAmount,
            feeAmount,
            netAmount,
            status: "PENDING"
        });
    }

    return { withdrawalId, userId, chain, asset, toAddress, grossAmount, feeAmount, netAmount, status: "PENDING" };
}

async function getPendingWithdrawals() {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query(
            "SELECT * FROM withdrawal_requests WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at ASC"
        );
        return res.rows.map((r) => ({
            withdrawalId: r.withdrawal_id,
            userId: r.user_id,
            chain: r.chain,
            asset: r.asset,
            toAddress: r.to_address,
            grossAmount: Number(r.gross_amount),
            feeAmount: Number(r.fee_amount),
            netAmount: Number(r.net_amount),
            status: r.status,
            createdAt: r.created_at
        }));
    } else {
        return await MongoWithdrawal.find({ status: { $in: ["PENDING", "FAILED"] } })
            .sort({ createdAt: 1 })
            .lean();
    }
}

async function getWithdrawalById(withdrawalId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query("SELECT * FROM withdrawal_requests WHERE withdrawal_id = $1", [withdrawalId]);
        if (!res.rows.length) return null;
        const r = res.rows;
        return {
            withdrawalId: r.withdrawal_id,
            userId: r.user_id,
            chain: r.chain,
            asset: r.asset,
            toAddress: r.to_address,
            grossAmount: Number(r.gross_amount),
            feeAmount: Number(r.fee_amount),
            netAmount: Number(r.net_amount),
            status: r.status,
            txHash: r.tx_hash
        };
    } else {
        return await MongoWithdrawal.findOne({ withdrawalId }).lean();
    }
}

async function updateWithdrawalStatus(withdrawalId, { status, txHash = null, adminNote = "", reviewedBy = "ADMIN" }) {
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `UPDATE withdrawal_requests 
             SET status = $1, tx_hash = COALESCE($2, tx_hash), admin_note = $3, reviewed_by = $4, updated_at = NOW()
             WHERE withdrawal_id = $5`,
            [status, txHash, adminNote, reviewedBy, withdrawalId]
        );
    } else {
        const update = { status, adminNote, reviewedBy, updatedAt: new Date() };
        if (txHash) update.txHash = txHash;
        await MongoWithdrawal.updateOne({ withdrawalId }, { $set: update });
    }
}
{
    // Basic address format validation per network
function isValidAddress(chain, address) {
    if (!address || typeof address !== "string") return false;
    if (["bsc", "ethereum", "polygon"].includes(chain)) return /^0x[a-fA-F0-9]{40}$/.test(address);
    if (chain === "tron") return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address);
    if (chain === "solana") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
    return false;
}

/**
 * 3. Customer Submits a Withdrawal Request (Locks Balance Immediately)
 * POST /api/checkout/withdraw
 * Body: { "userId": "user_123", "chain": "tron", "toAddress": "T...", "amount": 50 }
 */
router.post("/withdraw", async (req, res) => {
    try {
        const userId = req.user?.id || req.body.userId;
        const { chain, toAddress, amount } = req.body;
        const grossAmount = parseFloat(amount);
        const minWithdraw = Number(process.env.MIN_WITHDRAWAL_USDT || 10);
        const feeAmount = Number(process.env.WITHDRAWAL_FEE_USDT || 1);

        if (!userId) return res.status(400).json({ error: "userId is required" });
        if (!["tron", "bsc", "ethereum", "polygon", "solana"].includes(chain)) {
            return res.status(400).json({ error: "Unsupported withdrawal network" });
        }
        if (!isValidAddress(chain, toAddress)) {
            return res.status(400).json({ error: `Invalid ${chain.toUpperCase()} destination address` });
        }
        if (isNaN(grossAmount) || grossAmount < minWithdraw) {
            return res.status(400).json({ error: `Minimum withdrawal is ${minWithdraw} USDT` });
        }

        const ticket = await db.createWithdrawalRequest({
            userId,
            chain,
            asset: "USDT",
            toAddress: toAddress.trim(),
            grossAmount,
            feeAmount
        });

        res.json({
            success: true,
            message: "Withdrawal submitted and pending admin approval",
            withdrawal: ticket
        });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

}
{
    {
        const PAYOUT_USDT_CONTRACTS = {
    ethereum: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    bsc: "0x55d398326f99059fF775485246999027B3197955",
    polygon: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
    tron: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    solana: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
};

/**
 * 5. List All Pending / Failed Customer Withdrawals
 * GET /api/admin/withdrawals/pending
 */
router.get("/withdrawals/pending", async (req, res) => {
    try {
        const list = await db.getPendingWithdrawals();
        res.json({ withdrawals: list });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * 6. Approve Withdrawal & Send Real USDT On-Chain from Treasury Hot Wallet
 * POST /api/admin/withdrawals/:withdrawalId/approve
 */
router.post("/withdrawals/:withdrawalId/approve", async (req, res) => {
    const { withdrawalId } = req.params;
    const { adminId = "ADMIN", note = "Approved by admin" } = req.body;

    try {
        const wd = await db.getWithdrawalById(withdrawalId);
        if (!wd) return res.status(404).json({ error: "Withdrawal ticket not found" });
        if (!["PENDING", "FAILED"].includes(wd.status)) {
            return res.status(400).json({ error: `Cannot approve withdrawal in ${wd.status} state` });
        }

        // Lock ticket as PROCESSING so two admins cannot click Approve twice
        await db.updateWithdrawalStatus(withdrawalId, { status: "PROCESSING", adminNote: note, reviewedBy: adminId });

        const tokenContract = PAYOUT_USDT_CONTRACTS[wd.chain];
        let txHash = "";

        // Execute real blockchain transfer wrapped in Ninja Robot error diagnosis
        await ninja.executeWithAutoFix(`PAYOUT_${wd.chain.toUpperCase()}`, async () => {
            if (["ethereum", "bsc", "polygon"].includes(wd.chain)) {
                const receipt = await walletService.sendEvmToken(
                    process.env.PAYOUT_EVM_ENCRYPTED_KEY,
                    tokenContract,
                    wd.toAddress,
                    wd.netAmount,
                    wd.chain
                );
                txHash = receipt.hash;
            } else if (wd.chain === "tron") {
                txHash = await walletService.sendTrc20Token(
                    process.env.PAYOUT_TRON_ENCRYPTED_KEY,
                    tokenContract,
                    wd.toAddress,
                    wd.netAmount
                );
            } else if (wd.chain === "solana") {
                txHash = await walletService.sendSolanaSplToken(
                    process.env.PAYOUT_SOLANA_ENCRYPTED_KEY,
                    tokenContract,
                    wd.toAddress,
                    wd.netAmount
                );
            }
        });

        await db.updateWithdrawalStatus(withdrawalId, {
            status: "COMPLETED",
            txHash,
            adminNote: note,
            reviewedBy: adminId
        });

        ninja.log("OK", "WITHDRAWAL_PAID", `Paid ${wd.netAmount} USDT on ${wd.chain} to ${wd.toAddress} (TX: ${txHash})`);
        res.json({ success: true, withdrawalId, txHash, status: "COMPLETED" });
    } catch (err) {
        await db.updateWithdrawalStatus(withdrawalId, {
            status: "FAILED",
            adminNote: `Payout error: ${err.message}`,
            reviewedBy: adminId
        });
        res.status(500).json({ error: `On-chain payout failed: ${err.message}` });
    }
});

/**
 * 7. Reject Withdrawal & Automatically Refund Customer Ledger Balance
 * POST /api/admin/withdrawals/:withdrawalId/reject
 */
router.post("/withdrawals/:withdrawalId/reject", async (req, res) => {
    try {
        const { withdrawalId } = req.params;
        const { adminId = "ADMIN", reason = "Rejected by compliance/admin" } = req.body;

        const wd = await db.getWithdrawalById(withdrawalId);
        if (!wd) return res.status(404).json({ error: "Withdrawal ticket not found" });
        if (!["PENDING", "FAILED"].includes(wd.status)) {
            return res.status(400).json({ error: `Cannot reject withdrawal in ${wd.status} state` });
        }

        await db.updateWithdrawalStatus(withdrawalId, {
            status: "REJECTED",
            adminNote: reason,
            reviewedBy: adminId
        });

        // Refund 100% of grossAmount (including fee) back to customer's spendable balance
        const refund = await db.adjustCustomerBalance({
            userId: wd.userId,
            type: "ADMIN_CREDIT",
            amount: wd.grossAmount,
            reference: `Refund for Rejected Withdrawal ${withdrawalId}: ${reason}`,
            performedBy: adminId
        });

        ninja.log("WARN", "WITHDRAWAL_REJECTED", `Rejected ${withdrawalId} and refunded ${wd.grossAmount} USDT to ${wd.userId}`);
        res.json({ success: true, withdrawalId, status: "REJECTED", refund });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

    }
}
{
    import React, { useState } from "react";

export default function CustomerWithdraw({ userId, currentBalance = 0, apiBaseUrl = "https://yourdomain.com" }) {
    const [chain, setChain] = useState("tron");
    const [toAddress, setToAddress] = useState("");
    const [amount, setAmount] = useState("");
    const [loading, setLoading] = useState(false);
    const [feedback, setFeedback] = useState(null);

    const fee = 1.0;
    const numericAmount = parseFloat(amount) || 0;
    const youReceive = numericAmount > fee ? (numericAmount - fee).toFixed(2) : "0.00";

    async function handleSubmit(e) {
        e.preventDefault();
        setLoading(true);
        setFeedback(null);

        try {
            const res = await fetch(`${apiBaseUrl}/api/checkout/withdraw`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId, chain, toAddress, amount: numericAmount })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "Withdrawal failed");

            setFeedback({
                type: "success",
                text: `Withdrawal ticket ${data.withdrawal.withdrawalId} submitted! ${data.withdrawal.netAmount} USDT will be sent after admin approval.`
            });
            setAmount("");
            setToAddress("");
        } catch (err) {
            setFeedback({ type: "error", text: err.message });
        } finally {
            setLoading(false);
        }
    }

    return (
        <div className="max-w-md mx-auto p-6 bg-white rounded-2xl shadow-lg border border-gray-100">
            <div className="flex justify-between items-center mb-4">
                <h2 className="text-xl font-bold text-gray-900">Withdraw USDT</h2>
                <span className="text-xs font-semibold px-3 py-1 bg-blue-50 text-blue-700 rounded-full">
                    Available: ${Number(currentBalance).toFixed(2)}
                </span>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                    <label className="block text-xs font-semibold uppercase text-gray-500 mb-1">Network</label>
                    <select
                        value={chain}
                        onChange={(e) => setChain(e.target.value)}
                        className="w-full p-3 border border-gray-300 rounded-xl bg-gray-50 text-sm font-medium"
                    >
                        <option value="tron">Tron (TRC-20) — Fee: 1 USDT</option>
                        <option value="bsc">BNB Smart Chain (BEP-20) — Fee: 1 USDT</option>
                        <option value="polygon">Polygon — Fee: 1 USDT</option>
                        <option value="solana">Solana (SPL) — Fee: 1 USDT</option>
                    </select>
                </div>

                <div>
                    <label className="block text-xs font-semibold uppercase text-gray-500 mb-1">Destination Wallet Address</label>
                    <input
                        type="text"
                        placeholder={chain === "tron" ? "T..." : chain === "solana" ? "Solana address..." : "0x..."}
                        value={toAddress}
                        onChange={(e) => setToAddress(e.target.value)}
                        required
                        className="w-full p-3 border border-gray-300 rounded-xl font-mono text-xs"
                    />
                </div>

                <div>
                    <label className="block text-xs font-semibold uppercase text-gray-500 mb-1">Amount (USDT)</label>
                    <input
                        type="number"
                        step="0.01"
                        min="10"
                        max={currentBalance}
                        placeholder="Min 10.00 USDT"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        required
                        className="w-full p-3 border border-gray-300 rounded-xl text-sm"
                    />
                </div>

                <div className="p-3 bg-gray-50 rounded-xl flex justify-between text-xs text-gray-600">
                    <span>Network Fee: <strong>${fee.toFixed(2)}</strong></span>
                    <span>You Receive: <strong className="text-gray-900">${youReceive} USDT</strong></span>
                </div>

                <button
                    type="submit"
                    disabled={loading || numericAmount < 10}
                    className="w-full py-3 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50"
                >
                    {loading ? "Submitting Request..." : "Request Withdrawal"}
                </button>
            </form>

            {feedback && (
                <div
                    className={`mt-4 p-3 rounded-xl text-xs font-medium ${
                        feedback.type === "success" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"
                    }`}
                >
                    {feedback.text}
                </div>
            )}
        </div>
    );
}

}
{
    // ============================================================================
// WITHDRAWAL REQUEST SCHEMA (MONGODB)
// ============================================================================
const withdrawalSchema = new mongoose.Schema({
    withdrawalId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    chain: { type: String, enum: ["tron", "bsc", "ethereum", "polygon", "solana"], required: true },
    asset: { type: String, default: "USDT" },
    toAddress: { type: String, required: true },
    grossAmount: { type: Number, required: true }, // Total deducted from user
    feeAmount: { type: Number, required: true },   // Platform withdrawal fee
    netAmount: { type: Number, required: true },   // Exact amount sent on-chain
    status: {
        type: String,
        enum: ["PENDING", "PROCESSING", "COMPLETED", "REJECTED", "FAILED"],
        default: "PENDING",
        index: true
    },
    txHash: { type: String, default: null },
    adminNote: { type: String, default: "" },
    reviewedBy: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

const MongoWithdrawal = mongoose.model("Withdrawal", withdrawalSchema);

// Add this table inside initDatabase() under the PostgreSQL branch:
/*
CREATE TABLE IF NOT EXISTS withdrawal_requests (
    withdrawal_id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    chain VARCHAR(32) NOT NULL,
    asset VARCHAR(16) DEFAULT 'USDT',
    to_address VARCHAR(128) NOT NULL,
    gross_amount NUMERIC(18, 6) NOT NULL,
    fee_amount NUMERIC(18, 6) NOT NULL,
    net_amount NUMERIC(18, 6) NOT NULL,
    status VARCHAR(24) DEFAULT 'PENDING',
    tx_hash VARCHAR(128),
    admin_note TEXT,
    reviewed_by VARCHAR(128),
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);
*/

// ============================================================================
// WITHDRAWAL DATABASE OPERATIONS
// ============================================================================

async function createWithdrawalRequest({ userId, chain, asset = "USDT", toAddress, grossAmount, feeAmount }) {
    const netAmount = Number((grossAmount - feeAmount).toFixed(6));
    if (netAmount <= 0) throw new Error("Net withdrawal amount must be greater than 0");

    const withdrawalId = `WD_${Date.now()}_${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

    // 1. Atomically debit user's ledger balance first (throws if insufficient funds)
    await adjustCustomerBalance({
        userId,
        type: "WITHDRAWAL",
        amount: grossAmount,
        reference: `Withdrawal Lock (${withdrawalId}) -> ${toAddress}`,
        performedBy: "CUSTOMER"
    });

    // 2. Record PENDING withdrawal ticket
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `INSERT INTO withdrawal_requests 
            (withdrawal_id, user_id, chain, asset, to_address, gross_amount, fee_amount, net_amount, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')`,
            [withdrawalId, userId, chain, asset, toAddress, grossAmount, feeAmount, netAmount]
        );
    } else {
        await MongoWithdrawal.create({
            withdrawalId,
            userId,
            chain,
            asset,
            toAddress,
            grossAmount,
            feeAmount,
            netAmount,
            status: "PENDING"
        });
    }

    return { withdrawalId, userId, chain, asset, toAddress, grossAmount, feeAmount, netAmount, status: "PENDING" };
}

async function getPendingWithdrawals() {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query(
            "SELECT * FROM withdrawal_requests WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at ASC"
        );
        return res.rows.map((r) => ({
            withdrawalId: r.withdrawal_id,
            userId: r.user_id,
            chain: r.chain,
            asset: r.asset,
            toAddress: r.to_address,
            grossAmount: Number(r.gross_amount),
            feeAmount: Number(r.fee_amount),
            netAmount: Number(r.net_amount),
            status: r.status,
            createdAt: r.created_at
        }));
    } else {
        return await MongoWithdrawal.find({ status: { $in: ["PENDING", "FAILED"] } })
            .sort({ createdAt: 1 })
            .lean();
    }
}

async function getWithdrawalById(withdrawalId) {
    if (process.env.DB_TYPE === "postgres") {
        const res = await pgPool.query("SELECT * FROM withdrawal_requests WHERE withdrawal_id = $1", [withdrawalId]);
        if (!res.rows.length) return null;
        const r = res.rows;
        return {
            withdrawalId: r.withdrawal_id,
            userId: r.user_id,
            chain: r.chain,
            asset: r.asset,
            toAddress: r.to_address,
            grossAmount: Number(r.gross_amount),
            feeAmount: Number(r.fee_amount),
            netAmount: Number(r.net_amount),
            status: r.status,
            txHash: r.tx_hash
        };
    } else {
        return await MongoWithdrawal.findOne({ withdrawalId }).lean();
    }
}

async function updateWithdrawalStatus(withdrawalId, { status, txHash = null, adminNote = "", reviewedBy = "ADMIN" }) {
    if (process.env.DB_TYPE === "postgres") {
        await pgPool.query(
            `UPDATE withdrawal_requests 
             SET status = $1, tx_hash = COALESCE($2, tx_hash), admin_note = $3, reviewed_by = $4, updated_at = NOW()
             WHERE withdrawal_id = $5`,
            [status, txHash, adminNote, reviewedBy, withdrawalId]
        );
    } else {
        const update = { status, adminNote, reviewedBy, updatedAt: new Date() };
        if (txHash) update.txHash = txHash;
        await MongoWithdrawal.updateOne({ withdrawalId }, { $set: update });
    }
}

}
}
{
    
}
}
}
    
}
}
