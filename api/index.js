// api/index.js
const express = require('express');
const line = require('@line/bot-sdk');
const { GoogleSpreadsheet } = require('google-spreadsheet'); // Google Sheets API用
const { JWT } = require('google-auth-library');

//////////////////////////////////////////////////////////////////////////////////////
// 設定セクション
//////////////////////////////////////////////////////////////////////////////////////

const app = express();
app.use(express.json());

// LINEチャネル設定（Vercelの環境変数から取得）
const config = {
  channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN,
  channelSecret: process.env.CHANNEL_SECRET,
};
const client = new line.Client(config);

// Google Sheets設定（Vercel環境変数を使用）
const SHEET_ID = process.env.SPREADSHEET_ID; // シートIDのみ
const SHEET_NAME = '入院患者申送'; // 固定

// 状態をメモリで保持（デプロイ環境ではRedis等に置き換える）
const userStates = {};

//////////////////////////////////////////////////////////////////////////////////////
// 定数
//////////////////////////////////////////////////////////////////////////////////////

const AGE_KEYWORDS = [
  '90代以上', '80代', '70代', '60代', '50代',
  '40代', '30代', '20代', '10代以下'
];
const GENDER_KEYWORDS = ['女性', '男性'];
const DISEASE_KEYWORDS = [
  '頭蓋内出血（骨折）', '脳出血', '脳虚血', 'くも膜下出血',
  'てんかん発作', '脳震盪', '頭部外傷（飲酒酩酊）',
  'めまい', '脳腫瘍', 'その他'
];
const CONSULT_KEYWORDS = ['画像相談', '入院適応', 'その他'];

//////////////////////////////////////////////////////////////////////////////////////
// LINE Webhook受信
//////////////////////////////////////////////////////////////////////////////////////

app.post('/api/linebot', line.middleware(config), async (req, res) => {
  try {
    const events = req.body.events;
    await Promise.all(events.map(handleEvent));
    res.status(200).send('OK');
  } catch (err) {
    console.error('Error:', err);
    res.status(500).send('Server Error');
  }
});

//////////////////////////////////////////////////////////////////////////////////////
// イベント処理ロジック
//////////////////////////////////////////////////////////////////////////////////////

async function handleEvent(event) {
  if (event.type !== 'message' || event.message.type !== 'text') return;
  
  const userId = event.source.userId;
  const text = event.message.text.trim();
  const state = userStates[userId] || {};

  // --- Exit状態の処理 ---
  if (state.step === 'exit') {
    if (text === 'はい') {
      await handleExitYes(event.replyToken, userId, state.previousStep);
    } else if (text === 'いいえ') {
      delete userStates[userId];
      await replyText(event.replyToken, 'お疲れ様でした');
    }
    return;
  }

  // --- 開始トリガー ---
  if (text === '入院報告【申送】') {
    userStates[userId] = { step: 'age' };
    await replyQuick(event.replyToken, '年代を選択してください', AGE_KEYWORDS);
    return;
  }
  if (text === '症例相談【申送】') {
    userStates[userId] = { step: 'consult' };
    await replyQuick(event.replyToken, 'どのようなご相談でしょうか', CONSULT_KEYWORDS);
    return;
  }

  // --- 入力プロセス ---
  switch (state.step) {
    case 'age':
      if (AGE_KEYWORDS.includes(text)) {
        state.age = text;
        state.step = 'gender';
        await replyQuick(event.replyToken, '性別を選択してください', GENDER_KEYWORDS);
      }
      break;

    case 'gender':
      if (GENDER_KEYWORDS.includes(text)) {
        state.gender = text;
        state.step = 'disease';
        await replyQuick(event.replyToken, '疾患を選択してください', DISEASE_KEYWORDS);
      }
      break;

    case 'disease':
      if (DISEASE_KEYWORDS.includes(text)) {
        state.disease = text;
        state.step = 'confirm';
        const msg = `入院患者さんは、${state.age} ${state.gender}の${state.disease}の方でよろしいでしょうか`;
        await replyQuick(event.replyToken, msg, ['はい', 'いいえ']);
      }
      break;

    case 'confirm':
      if (text === 'はい') {
        await recordToSheet(state.age, state.gender, state.disease);
        delete userStates[userId];
        await replyText(event.replyToken, '登録が完了しました');
      } else if (text === 'いいえ') {
        delete userStates[userId];
        await replyText(event.replyToken, 'はじめから入力をお願いします', '入院報告【申送】');
      }
      break;

    case 'consult':
      if (CONSULT_KEYWORDS.includes(text)) {
        await handleConsult(event.replyToken, text);
        delete userStates[userId];
      }
      break;

    default:
      // 入力ミス時 → Exitモード
      state.previousStep = state.step;
      state.step = 'exit';
      await replyQuick(event.replyToken, '入力に間違いがあります。報告作業をつづけますか？', ['はい', 'いいえ']);
  }

  userStates[userId] = state;
}

//////////////////////////////////////////////////////////////////////////////////////
// LINE返信関数
//////////////////////////////////////////////////////////////////////////////////////

async function replyText(replyToken, text, qrText) {
  const message = {
    type: 'text',
    text: text,
  };
  if (qrText) {
    message.quickReply = {
      items: [{
        type: 'action',
        action: { type: 'message', label: qrText, text: qrText }
      }]
    };
  }
  await client.replyMessage(replyToken, message);
}

async function replyQuick(replyToken, text, keywords) {
  const quickReplyItems = keywords.map(k => ({
    type: 'action',
    action: { type: 'message', label: k, text: k }
  }));
  const message = {
    type: 'text',
    text: text,
    quickReply: { items: quickReplyItems }
  };
  await client.replyMessage(replyToken, message);
}

//////////////////////////////////////////////////////////////////////////////////////
// 相談メッセージ処理
//////////////////////////////////////////////////////////////////////////////////////

async function handleConsult(replyToken, keyword) {
  let message = '';
  switch (keyword) {
    case '画像相談':
      message = '個人情報が入らないように写真を添付し、オンコール医師へご連絡ください';
      break;
    case '入院適応':
      message = '簡潔に症例のまとめを送っていただくか、電話でご相談ください';
      break;
    case 'その他':
      message = '簡潔に内容を送っていただくか、電話でご相談ください';
      break;
  }
  await replyText(replyToken, message);
}

//////////////////////////////////////////////////////////////////////////////////////
// Exit処理
//////////////////////////////////////////////////////////////////////////////////////

async function handleExitYes(replyToken, userId, previousStep) {
  const state = userStates[userId] || {};
  state.step = previousStep;
  switch (previousStep) {
    case 'age':
      await replyQuick(replyToken, '年代を選択してください', AGE_KEYWORDS);
      break;
    case 'gender':
      await replyQuick(replyToken, '性別を選択してください', GENDER_KEYWORDS);
      break;
    case 'disease':
      await replyQuick(replyToken, '疾患を選択してください', DISEASE_KEYWORDS);
      break;
    case 'confirm':
      await replyQuick(replyToken, '内容を再確認してください', ['はい', 'いいえ']);
      break;
    default:
      await replyText(replyToken, 'はじめから入力をお願いします', '入院報告【申送】');
      delete userStates[userId];
  }
}

//////////////////////////////////////////////////////////////////////////////////////
// Googleスプレッドシート記録関数
//////////////////////////////////////////////////////////////////////////////////////

async function recordToSheet(age, gender, disease) {
  try {
    const serviceAccountAuth = new JWT({
      email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    const doc = new GoogleSpreadsheet(SHEET_ID, serviceAccountAuth);
    await doc.loadInfo();

    let sheet = doc.sheetsByTitle[SHEET_NAME];
    if (!sheet) {
      sheet = await doc.addSheet({ title: SHEET_NAME, headerValues: ['登録日時', '年代', '性別', '疾患'] });
    }

    await sheet.addRow({
      登録日時: new Date().toLocaleString('ja-JP'),
      年代: age,
      性別: gender,
      疾患: disease,
    });
  } catch (err) {
    console.error('Spreadsheet Error:', err);
  }
}

//////////////////////////////////////////////////////////////////////////////////////
// Vercelエクスポート
//////////////////////////////////////////////////////////////////////////////////////

module.exports = app;
