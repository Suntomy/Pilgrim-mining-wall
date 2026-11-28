require('dotenv').config();
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');

const app = express();

// Capture raw body for Monnify SHA-512 webhook verification
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

const BASE_URL = process.env.MONNIFY_BASE_URL || 'https://monnify.com';
const API_KEY = process.env.MONNIFY_API_KEY;
const SECRET_KEY = process.env.MONNIFY_SECRET_KEY;
const CONTRACT_CODE = process.env.MONNIFY_CONTRACT_CODE;
const WALLET_ACCOUNT = process.env.MONNIFY_WALLET_ACCOUNT;
const ADMIN_API_KEY = process.env.ADMIN_API_KEY;
const MERCHANT_NAME = process.env.MERCHANT_ACCOUNT_NAME || "Dounyo";
const MERCHANT_CUSTOMER_NAME = process.env.MERCHANT_CUSTOMER_NAME || "Olawale Abdul-ganiyu Adeshina";
const MERCHANT_EMAIL = process.env.MERCHANT_EMAIL;
const MERCHANT_BVN = process.env.MERCHANT_BVN;
const TERMII_API_KEY = process.env.TERMII_API_KEY;
const TERMII_SENDER_ID = process.env.TERMII_SENDER_ID || "Termii";
const ALERT_PHONE = process.env.ALERT_PHONE;

// Security Middleware: Blocks anyone without your secret x-api-key header
function requireAdminAuth(req, res, next) {
  const clientKey = req.headers['x-api-key'];
  if (!ADMIN_API_KEY || !clientKey || clientKey !== ADMIN_API_KEY) {
    return res.status(401).json({ success: false, message: 'Unauthorized access blocked.' });
  }
  next();
}

// 1. Authenticate with Monnify
async function getMonnifyToken() {
  const credentials = Buffer.from(`${API_KEY}:${SECRET_KEY}`).toString('base64');
  const response = await axios.post(
    `${BASE_URL}/api/v1/auth/login`,
    {},
    { headers: { Authorization: `Basic ${credentials}` }, timeout: 15000 }
  );
  return response.data.responseBody.accessToken;
}

// 2. Fetch Supported Banks
app.get('/api/banks', async (req, res) => {
  try {
    const token = await getMonnifyToken();
    const response = await axios.get(`${BASE_URL}/api/v1/banks`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 20000
    });
    res.json({
      success: true,
      count: response.data.responseBody.length,
      banks: response.data.responseBody
    });
  } catch (error) {
    res.status(502).json({ success: false, message: 'Unable to retrieve supported banks.' });
  }
});

// 3. Verify Bank Account Name
app.get('/api/verify-account', requireAdminAuth, async (req, res) => {
  try {
    const { accountNumber, bankCode } = req.query;
    const token = await getMonnifyToken();
    const response = await axios.get(
      `${BASE_URL}/api/v2/disbursements/account/validate?accountNumber=${accountNumber}&bankCode=${bankCode}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    res.json({ success: true, data: response.data.responseBody });
  } catch (error) {
    res.status(400).json({ success: false, message: error.response?.data?.responseMessage || 'Account verification failed.' });
  }
});

// 4. Generate Reserved Virtual Account (Protected by Admin Key)
app.post('/api/create-virtual-account', requireAdminAuth, async (req, res) => {
  try {
    const { accountReference, accountName, customerEmail, customerName, bvn } = req.body;
    const token = await getMonnifyToken();

    const payload = {
      accountReference: accountReference || `VA-${Date.now()}`,
      accountName: accountName || customerName,
      currencyCode: 'NGN',
      contractCode: CONTRACT_CODE,
      customerEmail,
      customerName,
      getAllAvailableBanks: true
    };
    if (bvn) payload.bvn = bvn;

    const response = await axios.post(
      `${BASE_URL}/api/v2/bank-transfer/reserved-accounts`,
      payload,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    res.json({
      success: true,
      accounts: response.data.responseBody.accounts,
      data: response.data.responseBody
    });
  } catch (error) {
    res.status(400).json({ success: false, message: 'Could not generate virtual account.' });
  }
});

// 5. Initiate Withdrawal Transfer (Protected by Admin Key)
app.post('/api/withdraw', requireAdminAuth, async (req, res) => {
  try {
    const { amount, reference, narration, bankCode, accountNumber, accountName } = req.body;
    const token = await getMonnifyToken();

    const payload = {
      amount: Number(amount),
      reference: reference || `WD-${Date.now()}`,
      narration: narration || 'Withdrawal Payout',
      destinationBankCode: bankCode,
      destinationAccountNumber: accountNumber,
      currency: 'NGN',
      sourceAccountNumber: WALLET_ACCOUNT,
      destinationAccountName: accountName
    };

    const response = await axios.post(
      `${BASE_URL}/api/v2/disbursements/single`,
      payload,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    res.json({
      success: true,
      message: 'Transfer initiated',
      data: response.data.responseBody
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.response?.data?.responseMessage || 'Withdrawal transfer failed.' });
  }
});


// Helper: Send Instant SMS Alert via Termii
async function sendSmsAlert(message) {
  if (!TERMII_API_KEY || !ALERT_PHONE) return;
  try {
    await axios.post("https://termii.com", {
      to: ALERT_PHONE,
      from: TERMII_SENDER_ID,
      sms: message,
      type: "plain",
      channel: "generic",
      api_key: TERMII_API_KEY
    });
    console.log("SMS Alert sent to", ALERT_PHONE);
  } catch (err) {
    console.error("SMS Alert failed:", err.response?.data || err.message);
  }
}

// 6. Verified Monnify Webhook (Detects Real Incoming Transfers Safely)
app.post('/api/webhook', (req, res) => {
  const signature = req.headers['monnify-signature'];
  if (!signature || !req.rawBody) {
    return res.status(401).send('Missing signature');
  }

  // Verify signature using SHA-512 HMAC with your Monnify Secret Key
  const computedHash = crypto
    .createHmac('sha512', SECRET_KEY)
    .update(req.rawBody)
    .digest('hex');

  if (computedHash !== signature) {
    console.warn('SECURITY ALERT: Rejected fake webhook attempt!');
    return res.status(401).send('Invalid signature');
  }

  const event = req.body;
  if (event.eventType === 'SUCCESSFUL_TRANSACTION') {
    const payment = event.eventData;
    console.log(`VERIFIED PAYMENT RECEIVED: NGN ${payment.amountPaid} | Ref: ${payment.transactionReference}`);
    const sender = payment.customer?.name || "Customer";
    sendSmsAlert(`Global Pilgrim Credit Alert: NGN ${payment.amountPaid} received from ${sender}. Ref: ${payment.transactionReference}`);
  }

  res.status(200).send('OK');
});


// 7. Generate Dedicated "Global Pilgrim" Virtual Account Linked to Your BVN & Email
app.post("/api/create-my-account", requireAdminAuth, async (req, res) => {
  try {
    const token = await getMonnifyToken();
    const payload = {
      accountReference: "GLOBAL-PILGRIM-MAIN",
      accountName: MERCHANT_NAME,
      currencyCode: "NGN",
      contractCode: CONTRACT_CODE,
      customerEmail: MERCHANT_EMAIL,
      customerName: MERCHANT_CUSTOMER_NAME,
      bvn: MERCHANT_BVN,
      getAllAvailableBanks: true
    };

    const response = await axios.post(
      `${BASE_URL}/api/v2/bank-transfer/reserved-accounts`,
      payload,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    res.json({
      success: true,
      accountName: MERCHANT_NAME,
      accounts: response.data.responseBody.accounts
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.response?.data?.responseMessage || "Could not create Global Pilgrim account."
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Secured Monnify server running locally on 127.0.0.1:${PORT}`);
});
