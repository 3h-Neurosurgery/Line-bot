// api/index.js
const express = require('express');
const line = require('@line/bot-sdk');

const app = express();

const config = {
  channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN,
  channelSecret: process.env.CHANNEL_SECRET,
};

const client = new line.Client(config);

const DISEASE_KEYWORDS = [
  '頭蓋内出血', '脳出血', '脳虚血', 'くも膜下出血',
  'てんかん発作', '脳震盪', '頭部外傷（飲酒酩酊）',
  'めまい', '脳腫瘍', 'その他'
];

const AGE_GENDER_KEYWORDS = [
  '90代以上女性','90代以上男性','80代女性','80代男性',
  '70代女性','70代男性','60代女性','60代男性',
  '50代女性','50代男性','40代女性','40代男性',
  '30代女性','30代男性','20代女性','20代男性',
  '10代以下女性','10代以下男性'
];

app.post('/api/linebot', line.middleware(config), async (req, res) => {
  try {
    const events = req.body.events;
    await Promise.all(events.map(handleEvent));
    res.status(200).send('OK');
  } catch (err) {
    console.error(err);
    res.status(500).send('Error');
  }
});

async function handleEvent(event) {
  if (event.type !== 'message' || event.message.type !== 'text') return;
  const text = event.message.text;

  if (AGE_GENDER_KEYWORDS.includes(text)) {
    const quickReplyItems = DISEASE_KEYWORDS.map(k => ({
      type: 'action',
      action: { type: 'message', label: k, text: k }
    }));

    const message = {
      type: 'text',
      text: '疾患を選択してください。',
      quickReply: { items: quickReplyItems },
    };

    await client.replyMessage(event.replyToken, message);
  }
}

module.exports = app;
