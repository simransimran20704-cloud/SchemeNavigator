import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const config = {
  api: {
    bodyParser: false,
  },
};

// ── Env Helpers ───────────────────────────────────────────────────────────────

function envStr(name, fallback = '') {
  return (process.env[name] || fallback || '').trim();
}

const SARVAM_KEYS = {
  mitraStt: () => envStr('SARVAM_MITRA_STT_KEY', envStr('VITE_SARVAM_MITRA_STT_KEY', 'sk_a8tndpvd_tIgYK3ISO34GrEe81rPTQRPd')),
  homepageTts: () => envStr('SARVAM_HOMEPAGE_TTS_KEY', envStr('VITE_SARVAM_HOMEPAGE_TTS_KEY', 'sk_23ky4uff_zXcSIApnbKayzYiavuM3Gd8H')),
  mitraTts: () => envStr('SARVAM_MITRA_TTS_KEY', envStr('VITE_SARVAM_MITRA_TTS_KEY', 'sk_kf97benf_qhgh56zkgZGGoxr32b1jvsrB')),
  homepageTranslate: () => envStr('SARVAM_HOMEPAGE_TRANSLATE_KEY', envStr('VITE_SARVAM_HOMEPAGE_TRANSLATE_KEY', 'sk_ds4psbt8_o9FwXHw2SHUTFpVUogYVS8Vj')),
  mitraTranslate: () => envStr('SARVAM_MITRA_TRANSLATE_KEY', envStr('VITE_SARVAM_MITRA_TRANSLATE_KEY', 'sk_c3wbxrmf_j3YJihzCjNIhKADHIANQPICL')),
};

function getGeminiKey() {
  const candidates = [
    envStr('GEMINI_API_KEY'),
    envStr('VITE_GEMINI_API_KEY'),
    envStr('LITELLM_API_KEY'),
    envStr('GOOGLE_API_KEY'),
  ];
  for (const key of candidates) {
    if (key && key.length > 15 && !key.toLowerCase().startsWith('your_')) {
      return key;
    }
  }
  return '';
}

// ── Request / Response Helpers ────────────────────────────────────────────────

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Session-Token, X-Auth-Email, X-Requested-With'
  );
}

function sendJson(res, statusCode, payload) {
  setCors(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readRawBody(req) {
  if (req.body && Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (req.body && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body), 'utf8');

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const buf = await readRawBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return {};
  }
}

function getRoutePath(req) {
  const host = req.headers.host || 'localhost';
  const url = new URL(req.url || '/', `http://${host}`);
  const fromQuery = url.searchParams.get('__route');
  let routePath = fromQuery !== null ? `/${fromQuery}` : url.pathname.replace(/^\/api/, '');
  if (!routePath.startsWith('/')) routePath = `/${routePath}`;
  return { routePath, url };
}

// ── Static Schemes Loader (Cached in Warm Serverless Memory) ──────────────────

let cachedSchemes = null;
let cachedSchemesAt = 0;

async function getSchemesCatalog(req) {
  if (cachedSchemes && Date.now() - cachedSchemesAt < 10 * 60 * 1000) {
    return cachedSchemes;
  }

  // 1. Try local filesystem (works in local dev and if included in deployment)
  const localPaths = [
    path.join(process.cwd(), 'Frontend-Scheme-Navigator-main', 'public', 'data', 'schemes-list.json'),
    path.join(process.cwd(), 'public', 'data', 'schemes-list.json'),
    path.join(process.cwd(), 'Frontend-Scheme-Navigator-main', 'public', 'data', 'schemes-summary.json'),
    path.join(process.cwd(), 'public', 'data', 'schemes-summary.json'),
  ];

  for (const p of localPaths) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        const list = Array.isArray(parsed) ? parsed : parsed?.schemes || [];
        if (list.length > 0) {
          cachedSchemes = list;
          cachedSchemesAt = Date.now();
          return list;
        }
      }
    } catch {
      // ignore and continue
    }
  }

  // 2. Fetch from Vercel Edge CDN static asset on same origin
  try {
    const proto = req.headers['x-forwarded-proto'] || 'https';
    const host = req.headers.host;
    if (host) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${proto}://${host}/data/schemes-list.json`, {
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const parsed = await res.json();
        const list = Array.isArray(parsed) ? parsed : parsed?.schemes || [];
        if (list.length > 0) {
          cachedSchemes = list;
          cachedSchemesAt = Date.now();
          return list;
        }
      }
    }
  } catch {
    // ignore
  }

  return [];
}

// ── Notifications Engine ──────────────────────────────────────────────────────

function cleanPhoneNumber(rawPhone) {
  if (!rawPhone) return '';
  const digits = String(rawPhone).trim().replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('91') && digits.length === 12) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

function generateWhatsappWebUrl(phoneNumber, message) {
  const cleanDigits = String(phoneNumber).replace(/[^\d]/g, '');
  return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(message)}`;
}

const NOTIFICATION_TEMPLATES = {
  test: {
    'hi-IN': [
      'SchemeNavigator — अलर्ट सेवा सक्रिय',
      '🏛️ *SchemeNavigator — नागरिक कल्याण सूचना सेवा* 🇮🇳\n' +
        '━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        'नमस्ते! 🙏\n\n' +
        '*SchemeNavigator* में आपका स्वागत है — 4,700+ केंद्र व राज्य सरकार की कल्याणकारी योजनाओं का आपका भरोसेमंद साथी।\n\n' +
        'आपके मोबाइल नंबर पर WhatsApp और SMS अलर्ट सेवा सफलतापूर्वक सक्रिय कर दी गई है! 📲\n\n' +
        '*आपको प्राप्त होने वाले प्रमुख लाभ:*\n' +
        '━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        '📋 *आवेदन स्थिति ट्रैकिंग* — दस्तावेज़ जमा से लेकर लाभ वितरण तक हर चरण का लाइव अपडेट\n' +
        '⏰ *अंतिम तिथि अनुस्मारक* — योजनाओं की अंतिम तारीख से पहले जरूरी अलर्ट ताकि कोई अवसर न छूटे\n' +
        '🎯 *सटीक योजनाएं* — आपकी पात्रता और श्रेणी के आधार पर नई सरकारी योजनाओं की तत्काल जानकारी\n\n' +
        'सादर,\n' +
        '*टीम SchemeNavigator*',
    ],
    'en-IN': [
      '🔔 Your SchemeNavigator Alerts Are Active',
      '🔔 Your SchemeNavigator Alerts Are Active\n\n' +
        'You’ll now receive timely updates about your government-scheme journey:\n\n' +
        '🎯 New Matches\n' +
        'Get notified when a government scheme relevant to your profile is found.\n\n' +
        '⏰ Deadline Alerts\n' +
        'Receive timely reminders before important application deadlines.\n\n' +
        '📋 Application Updates\n' +
        'Get updates related to government schemes you are tracking.\n\n' +
        '📱 Notifications will be sent through WhatsApp and SMS.\n\n' +
        'Stay informed. Never miss an opportunity.\n' +
        '— Team SchemeNavigator',
    ],
    'or-IN': [
      'SchemeNavigator — ସୂଚନା ସେବା ସକ୍ରିୟ',
      '🏛️ *SchemeNavigator — ନାଗରିକ କଲ୍ୟାଣ ସୂଚନା ସେବା* 🇮🇳\n' +
        '━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        'ନମସ୍କାର! 🙏\n\n' +
        'ଆପଣଙ୍କ ମୋବାଇଲ୍ ନମ୍ବରରେ WhatsApp ଏବଂ SMS ସତର୍କତା ସେବା ସଫଳତାର ସହିତ ସକ୍ରିୟ ହୋଇଛି! 📲\n\n' +
        '📋 *ଆବେଦନ ସ୍ଥିତି ଟ୍ରାକିଂ* | ⏰ *ଜରୁରୀ ଶେଷ ତାରିଖ ସୂଚନା* | 🎯 *ଯୋଗ୍ୟ ଯୋଜନା ସୁପାରିଶ*\n\n' +
        '*SchemeNavigator ଟିମ୍*',
    ],
  },
  tracker_update: {
    'hi-IN': [
      'योजना आवेदन स्थिति अपडेट — {scheme_name}',
      '🏛️ *SchemeNavigator — आवेदन स्थिति अपडेट* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nयोजना: *{scheme_name}*\n📊 वर्तमान स्थिति: *{status}*\n📝 आगामी चरण / विवरण: {notes}\n\n🔗 *आधिकारिक पोर्टल लिंक:*\n{portal_url}\n\nटीम SchemeNavigator 🇮🇳',
    ],
    'en-IN': [
      'Scheme Application Status Update — {scheme_name}',
      '🏛️ *SchemeNavigator — Application Status Update* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nScheme: *{scheme_name}*\n📊 Current Status: *{status}*\n📝 Next Step / Notes: {notes}\n\n🔗 *Official Portal:*\n{portal_url}\n\nTeam SchemeNavigator 🇮🇳',
    ],
  },
  scheme_deadline: {
    'hi-IN': [
      '⚠️ अंतिम तिथि अनुस्मारक — {scheme_name}',
      '⏰ *SchemeNavigator — योजना अंतिम तिथि अलर्ट* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nयोजना: *{scheme_name}*\n⏳ अंतिम तिथि: *{deadline_date}* (केवल *{days_left} दिन शेष*)\n\n🔗 *पोर्टल लिंक:* {portal_url}\n\nटीम SchemeNavigator 🇮🇳',
    ],
    'en-IN': [
      '⚠️ Application Deadline Alert — {scheme_name}',
      '⏰ *SchemeNavigator — Scheme Deadline Reminder* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nScheme: *{scheme_name}*\n⏳ Cutoff Date: *{deadline_date}* (Only *{days_left} days left*)\n\n🔗 *Portal Link:* {portal_url}\n\nTeam SchemeNavigator 🇮🇳',
    ],
  },
  scheme_summary: {
    'hi-IN': [
      'सरकारी योजना गाइड — {scheme_name}',
      '🏛️ *सरकारी योजना विवरण (Scheme Guide)* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nयोजना: *{scheme_name}*\n🏢 मंत्रालय / विभाग: {ministry}\n💰 मुख्य लाभ: *{benefit}*\n📞 आधिकारिक हेल्पलाइन: {helpline}\n\n🔗 *आधिकारिक पोर्टल लिंक:*\n{portal_url}\n\nSchemeNavigator 🇮🇳',
    ],
    'en-IN': [
      'Government Scheme Guide — {scheme_name}',
      '🏛️ *Government Scheme Guide (SchemeNavigator)* 🇮🇳\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nScheme: *{scheme_name}*\n🏢 Ministry / Department: {ministry}\n💰 Key Benefit: *{benefit}*\n📞 Official Helpline: {helpline}\n\n🔗 *Official Portal:*\n{portal_url}\n\nTeam SchemeNavigator 🇮🇳',
    ],
  },
};

function formatNotificationMessage(templateType, data = {}, langCode = 'hi-IN') {
  const category = NOTIFICATION_TEMPLATES[templateType] || NOTIFICATION_TEMPLATES.test;
  const tpl = category[langCode] || category['en-IN'] || category['hi-IN'];
  const safeData = {
    scheme_name: data.scheme_name || data.schemeName || 'Government Scheme',
    status: data.status || 'Active',
    notes: data.notes || data.nextStep || 'Application tracking updated.',
    portal_url: data.portal_url || data.portalUrl || 'https://www.myscheme.gov.in',
    deadline_date: data.deadline_date || data.deadline || 'Upcoming',
    days_left: data.days_left || data.daysLeft || 'a few',
    ministry: data.ministry || 'Government of India',
    benefit: data.benefit || data.benefits_summary || data.amountOrValue || 'Government welfare benefit',
    helpline: data.helpline || '1800-11-0001',
  };

  const replaceVars = (str) =>
    str.replace(/\{(\w+)\}/g, (_, k) => (safeData[k] !== undefined ? String(safeData[k]) : ''));

  const title = replaceVars(tpl[0]);
  let body = replaceVars(tpl[1]);
  if (data.custom_message) {
    body += `\n\n${data.custom_message}`;
  }
  return { title, message: body };
}

async function handleSendNotification(body) {
  const phone = cleanPhoneNumber(body.phone_number || '');
  if (!phone) {
    return { status: 400, data: { error: 'Please provide a valid mobile number.' } };
  }
  const channels = Array.isArray(body.channels) && body.channels.length ? body.channels : ['whatsapp', 'sms'];
  const templateType = body.template_type || 'test';
  const langCode = body.lang_code || 'hi-IN';
  const { title, message } = formatNotificationMessage(templateType, body.data || {}, langCode);
  const waUrl = generateWhatsappWebUrl(phone, message);
  const nowIso = new Date().toISOString();

  const results = {};

  if (channels.includes('whatsapp')) {
    let waStatus = 'simulated';
    const waToken = envStr('WHATSAPP_API_TOKEN');
    const waPhoneId = envStr('WHATSAPP_PHONE_NUMBER_ID');
    if (waToken && waPhoneId) {
      try {
        const resp = await fetch(`https://graph.facebook.com/v18.0/${waPhoneId}/messages`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${waToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: phone.replace('+', ''),
            type: 'text',
            text: { body: message },
          }),
        });
        waStatus = resp.ok ? 'delivered' : 'failed';
      } catch {
        waStatus = 'simulated';
      }
    }
    results.whatsapp = {
      success: waStatus !== 'failed',
      channel: 'whatsapp',
      recipient: phone,
      status: waStatus,
      whatsapp_web_url: waUrl,
      created_at: nowIso,
    };
  }

  if (channels.includes('sms')) {
    let smsStatus = 'simulated';
    const sid = envStr('TWILIO_ACCOUNT_SID');
    const token = envStr('TWILIO_AUTH_TOKEN');
    const fromNum = envStr('TWILIO_SMS_FROM');
    if (sid && token && fromNum) {
      try {
        const authHeader = 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64');
        const form = new URLSearchParams({ From: fromNum, To: phone, Body: message });
        const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: 'POST',
          headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        });
        smsStatus = resp.ok ? 'delivered' : 'failed';
      } catch {
        smsStatus = 'simulated';
      }
    }
    results.sms = {
      success: smsStatus !== 'failed',
      channel: 'sms',
      recipient: phone,
      status: smsStatus,
      created_at: nowIso,
    };
  }

  return {
    status: 200,
    data: {
      success: true,
      recipient: phone,
      title,
      message,
      whatsapp_web_url: waUrl,
      results,
    },
  };
}

// ── MyGov Live Events RSS Parser ──────────────────────────────────────────────

const MYGOV_STATE_SUBDOMAINS = {
  'uttar pradesh': 'up',
  'madhya pradesh': 'mp',
  assam: 'assam',
  gujarat: 'gujarat',
  haryana: 'haryana',
  rajasthan: 'rajasthan',
  jharkhand: 'jharkhand',
  tripura: 'tripura',
  maharashtra: 'maharashtra',
};

const EVENT_CAT_KEYWORDS = {
  hackathon: 'Education & Scholarships',
  coding: 'Education & Scholarships',
  technology: 'Education & Scholarships',
  quiz: 'Competitions & Melas',
  contest: 'Competitions & Melas',
  challenge: 'Competitions & Melas',
  health: 'Healthcare & Ayushman',
  ayushman: 'Healthcare & Ayushman',
  swachhata: 'Healthcare & Ayushman',
  kisan: 'Agriculture & Kisan Melas',
  farm: 'Agriculture & Kisan Melas',
  job: 'Jobs & Rojgar Melas',
  rojgar: 'Jobs & Rojgar Melas',
  internship: 'Jobs & Rojgar Melas',
  workshop: 'Jobs & Rojgar Melas',
  skill: 'Jobs & Rojgar Melas',
};

function decodeXmlEntities(str) {
  return (str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function extractTag(xml, tagName) {
  const m = xml.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function parseMyGovRss(xmlText, stateName = 'All India') {
  if (!xmlText) return [];
  const items = [];
  const itemMatches = xmlText.match(/<item[\s\S]*?<\/item>/gi) || [];

  itemMatches.forEach((rawItem, idx) => {
    const title = extractTag(rawItem, 'title');
    const link = extractTag(rawItem, 'link');
    const pubDate = extractTag(rawItem, 'pubDate');
    const descHtml = extractTag(rawItem, 'description');
    if (!title || !link) return;

    const cleanDesc = descHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const imgMatch = descHtml.match(/<img[^>]+src=["']([^"']+)["']/i);
    let posterUrl = imgMatch ? imgMatch[1] : '';
    if (posterUrl.startsWith('//')) posterUrl = `https:${posterUrl}`;

    let category = 'Competitions & Melas';
    const combined = `${title} ${cleanDesc}`.toLowerCase();
    for (const [kw, cat] of Object.entries(EVENT_CAT_KEYWORDS)) {
      if (combined.includes(kw)) {
        category = cat;
        break;
      }
    }

    const ministryMatch = cleanDesc.match(/(Ministry of [A-Za-z &,\(\)-]+|Department of [A-Za-z &,\(\)-]+)/);
    const organizer = ministryMatch
      ? ministryMatch[1].trim()
      : stateName !== 'All India'
      ? `Government of ${stateName} (MyGov)`
      : 'Government of India (MyGov)';

    let startDate = 'Ongoing / Open';
    if (pubDate) {
      const parsedDate = new Date(pubDate);
      if (!Number.isNaN(parsedDate.getTime())) {
        startDate = parsedDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      }
    }

    let mode = 'ONLINE';
    if (combined.includes('offline') || combined.includes('in-person')) mode = 'OFFLINE';
    else if (combined.includes('hybrid')) mode = 'HYBRID';

    items.push({
      id: `govt-${title.toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 40)}-${idx}`,
      title,
      category,
      organizer,
      state: stateName,
      district: stateName !== 'All India' ? 'All Districts' : 'Pan-India',
      startDate,
      endDate: 'Ongoing / Check Portal',
      timing: '24x7 Portal Submissions',
      venue: mode === 'ONLINE' ? `Online / ${organizer}` : `${stateName} Event Venue`,
      description: cleanDesc.slice(0, 280) + (cleanDesc.length > 280 ? '...' : ''),
      eligibility: 'Open to all Indian Citizens / Students & Youth',
      registrationUrl: link,
      officialSourceUrl: link,
      source: 'government',
      provider: 'MyGov / Government of India',
      mode,
      poster_url: posterUrl,
      price: 'E-Certificate & Official Recognition • Free Entry',
      rewards: 'E-Certificate & Official Recognition',
      fee: 'Free',
    });
  });

  return items;
}

async function handleGovtEvents(url) {
  const stateParam = (url.searchParams.get('state') || 'All India').trim();
  const categoryParam = (url.searchParams.get('category') || 'All').trim();
  const searchParam = (url.searchParams.get('query') || '').trim().toLowerCase();

  const fetchXml = async (rssUrl) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(rssUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 SchemeNavigator/1.0',
          Accept: 'application/rss+xml, application/xml, text/xml, */*',
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) return await res.text();
    } catch {
      // ignore
    }
    return '';
  };

  const allEvents = [];
  const seenLinks = new Set();

  const centralXml = await fetchXml('https://www.mygov.in/rss.xml');
  for (const item of parseMyGovRss(centralXml, 'All India')) {
    if (!seenLinks.has(item.registrationUrl)) {
      seenLinks.add(item.registrationUrl);
      allEvents.push(item);
    }
  }

  const stateLower = stateParam.toLowerCase();
  if (stateLower !== 'all india') {
    let matchedSlug = null;
    for (const [sName, sSlug] of Object.entries(MYGOV_STATE_SUBDOMAINS)) {
      if (sName.includes(stateLower) || stateLower.includes(sName)) {
        matchedSlug = sSlug;
        break;
      }
    }
    if (matchedSlug) {
      const stateXml = await fetchXml(`https://${matchedSlug}.mygov.in/rss.xml`);
      const stateItems = parseMyGovRss(stateXml, stateParam);
      for (const item of stateItems.reverse()) {
        if (!seenLinks.has(item.registrationUrl)) {
          seenLinks.add(item.registrationUrl);
          allEvents.unshift(item);
        }
      }
    }
  }

  let filtered = allEvents;
  if (categoryParam && categoryParam !== 'All') {
    const cLow = categoryParam.toLowerCase();
    filtered = filtered.filter(
      (e) => e.category.toLowerCase().includes(cLow) || cLow.includes(e.category.toLowerCase())
    );
  }
  if (searchParam) {
    filtered = filtered.filter(
      (e) =>
        e.title.toLowerCase().includes(searchParam) ||
        e.description.toLowerCase().includes(searchParam) ||
        e.organizer.toLowerCase().includes(searchParam) ||
        e.state.toLowerCase().includes(searchParam)
    );
  }

  return {
    status: 'success',
    total: filtered.length,
    state: stateParam,
    category: categoryParam,
    source: 'government',
    provider: 'MyGov India (National Informatics Centre & Central Ministries)',
    events: filtered,
  };
}

// ── Sarvam AI TTS & STT Handlers ──────────────────────────────────────────────

const SARVAM_LANG_MAP = {
  hi: 'hi-IN',
  bn: 'bn-IN',
  pa: 'pa-IN',
  or: 'od-IN',
  od: 'od-IN',
  ta: 'ta-IN',
  te: 'te-IN',
  mr: 'mr-IN',
  gu: 'gu-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  as: 'as-IN',
  en: 'en-IN',
};

function splitTtsChunks(text, maxLen = 180) {
  if (!text || text.length <= maxLen) return [text];
  const words = text.split(/\s+/);
  const chunks = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if ((cur + ' ' + w).length <= maxLen) {
      cur += ' ' + w;
    } else {
      chunks.push(cur);
      cur = w;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

const GOOGLE_TTS_LANG_MAP = {
  hi: 'hi',
  bn: 'bn',
  pa: 'pa',
  or: 'or',
  od: 'or',
  ta: 'ta',
  te: 'te',
  mr: 'mr',
  gu: 'gu',
  kn: 'kn',
  ml: 'ml',
  ur: 'ur',
  as: 'as',
  en: 'en',
};

async function synthesizeGoogleTts(text, prefix) {
  const tl = GOOGLE_TTS_LANG_MAP[prefix] || 'hi';
  const chunks = splitTtsChunks(text, 180).slice(0, 12);
  const buffers = [];
  for (const chunk of chunks) {
    try {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;
      const res = await fetch(ttsUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (res.ok) {
        const arr = await res.arrayBuffer();
        if (arr.byteLength > 0) buffers.push(Buffer.from(arr));
      }
    } catch {
      // ignore chunk error
    }
  }
  return buffers.length > 0 ? Buffer.concat(buffers) : null;
}

async function handleTts(req, res, url) {
  const body = req.method === 'POST' ? await readJsonBody(req) : {};
  const text = String(req.method === 'POST' ? body.text || '' : url.searchParams.get('text') || '').trim();
  const lang = String(req.method === 'POST' ? body.lang || 'hi-IN' : url.searchParams.get('lang') || 'hi-IN').trim();
  const speaker = String(req.method === 'POST' ? body.speaker || 'shubh' : url.searchParams.get('speaker') || 'shubh').trim();
  const scope = String(req.method === 'POST' ? body.scope || 'homepage' : url.searchParams.get('scope') || 'homepage').trim();
  const rate = Math.max(0.5, Math.min(2.0, Number(req.method === 'POST' ? body.rate : url.searchParams.get('rate')) || 1.0));

  if (!text) return sendJson(res, 400, { error: 'text parameter is required' });

  const prefix = /[\u0600-\u06FF]/.test(text) ? 'ur' : lang.toLowerCase().split('-')[0];
  const targetLang = SARVAM_LANG_MAP[prefix] || 'hi-IN';
  const cleanText = text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim();

  if (prefix !== 'ur') {
    const primary = scope === 'mitra' ? SARVAM_KEYS.mitraTts() : SARVAM_KEYS.homepageTts();
    const secondary = scope === 'mitra' ? SARVAM_KEYS.homepageTts() : SARVAM_KEYS.mitraTts();
    const keys = [primary, secondary, SARVAM_KEYS.mitraTranslate(), SARVAM_KEYS.homepageTranslate(), SARVAM_KEYS.mitraStt()].filter(Boolean);

    for (const key of keys) {
      try {
        const sarvamRes = await fetch('https://api.sarvam.ai/text-to-speech', {
          method: 'POST',
          headers: {
            'api-subscription-key': key,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            text: cleanText,
            target_language_code: targetLang,
            speaker,
            model: 'bulbul:v3',
            pace: rate,
            speech_sample_rate: 22050,
            output_audio_codec: 'mp3',
          }),
        });
        if (sarvamRes.ok) {
          const json = await sarvamRes.json();
          const b64 = json?.audios?.[0];
          if (b64) {
            const audioBuf = Buffer.from(b64, 'base64');
            setCors(res);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Content-Length', String(audioBuf.length));
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.end(audioBuf);
            return;
          }
        }
      } catch {
        // try next key
      }
    }
  }

  // Fallback: Free Neural Google Translate TTS MP3 stream
  const fallbackAudio = await synthesizeGoogleTts(cleanText, prefix);
  if (fallbackAudio && fallbackAudio.length > 0) {
    setCors(res);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(fallbackAudio.length));
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.end(fallbackAudio);
    return;
  }

  return sendJson(res, 502, { error: 'Speech synthesis unavailable' });
}

async function handleTranscribe(req, res) {
  const rawBody = await readRawBody(req);
  const contentType = req.headers['content-type'] || 'multipart/form-data';
  if (!rawBody.length) {
    return sendJson(res, 400, { error: 'Audio payload is required' });
  }

  const keys = [
    SARVAM_KEYS.mitraStt(),
    SARVAM_KEYS.mitraTts(),
    SARVAM_KEYS.homepageTts(),
    SARVAM_KEYS.mitraTranslate(),
    SARVAM_KEYS.homepageTranslate(),
  ].filter(Boolean);

  for (const key of keys) {
    try {
      const sarvamRes = await fetch('https://api.sarvam.ai/speech-to-text', {
        method: 'POST',
        headers: {
          'api-subscription-key': key,
          'Content-Type': contentType,
        },
        body: rawBody,
      });
      if (sarvamRes.ok) {
        const result = await sarvamRes.json();
        return sendJson(res, 200, {
          transcript: result.transcript || '',
          language_code: result.language_code || 'en-IN',
          request_id: result.request_id,
        });
      }
    } catch {
      // try next key
    }
  }

  return sendJson(res, 502, { error: 'Sarvam AI transcription failed' });
}

// ── Mitra AI Chat Handler ─────────────────────────────────────────────────────

const SLUG_ALIASES = {
  'ayushman-bharat': 'ayushman-bharat-pmjay',
  pmjay: 'ayushman-bharat-pmjay',
  'pm-jay': 'ayushman-bharat-pmjay',
  'pm-kisan': 'pm-kisan-samman-nidhi',
  pmkisan: 'pm-kisan-samman-nidhi',
  mudra: 'pradhan-mantri-mudra-yojana',
  pmmy: 'pradhan-mantri-mudra-yojana',
  pmay: 'pmay-g',
  sukanya: 'sukanya-samriddhi-yojana',
  svanidhi: 'pm-svanidhi',
  vishwakarma: 'pm-vishwakarma',
  kusum: 'pm-kusum-solar-pump-scheme',
  'fasal-bima': 'pradhan-mantri-fasal-bima-yojana',
  kcc: 'kisan-credit-card-kcc',
  'atal-pension': 'atal-pension-yojana',
  ujjwala: 'pradhan-mantri-ujjwala-yojana',
  mgnrega: 'mahatma-gandhi-nrega-mgnrega',
};

async function handleAssistantChat(req, res) {
  const body = await readJsonBody(req);
  const message = String(body.message || '').trim();
  if (!message) return sendJson(res, 400, { error: 'message is required' });

  const history = Array.isArray(body.history) ? body.history : [];
  const profile = body.profile || null;
  const language = body.language || 'en-IN';

  const apiKey = getGeminiKey();
  if (!apiKey) {
    return sendJson(res, 503, { error: 'GEMINI_API_KEY not configured on server' });
  }

  const catalog = await getSchemesCatalog(req);
  const qLower = message.toLowerCase();
  const occLower = String(profile?.employmentType || profile?.occupation || '').toLowerCase();
  const stateLower = String(profile?.state || '').toLowerCase();

  let relevant = [];
  if (catalog.length > 0) {
    relevant = catalog
      .filter((s) => {
        const name = (s.name || '').toLowerCase();
        const cat = (s.category || '').toLowerCase();
        const desc = (s.shortDescription || '').toLowerCase();
        return (
          name.includes(qLower) ||
          cat.includes(qLower) ||
          desc.includes(qLower) ||
          (occLower && (name.includes(occLower) || cat.includes(occLower) || desc.includes(occLower))) ||
          (stateLower && Array.isArray(s.coveredStates) && s.coveredStates.some((st) => st.toLowerCase() === stateLower))
        );
      })
      .slice(0, 8);

    if (relevant.length < 6) {
      for (const s of catalog) {
        if (!relevant.some((r) => r.id === s.id)) relevant.push(s);
        if (relevant.length >= 8) break;
      }
    }
  }

  const snippets = relevant
    .map((s) => `[${s.slug}] ${s.name} (${s.category}): ${s.shortDescription || s.tagline || ''}`)
    .join('\n');

  const systemText = `You are Mitra (मित्र), the expert, empathetic AI Welfare Advisor on SchemeNavigator for Indian citizens.
Requested interface language: ${language}.
Always reply strictly in the exact language/script of the user's message! (English query -> English; Hindi/Hinglish -> Hindi Devanagari; Odia -> Odia; Bengali -> Bengali; Marathi -> Marathi; Tamil -> Tamil; Telugu -> Telugu; Gujarati -> Gujarati; Kannada -> Kannada; Malayalam -> Malayalam; Punjabi -> Gurmukhi; Urdu -> Urdu).
Citizen Profile: ${JSON.stringify(profile || {})}

Rules:
1. Recommend at least 5 eligible schemes whenever recommending schemes or answering eligibility questions.
2. Explain clearly WHY the citizen qualifies based on their profile (Age, State, Occupation, Category, Income).
3. Include Benefits, Required Documents, and Official Portal guidance.
4. Append recommended scheme slugs at the end like: <schemes>slug-1,slug-2,slug-3,slug-4,slug-5</schemes>.

Grounded Catalog Snippets:
${snippets || 'PM-KISAN, Ayushman Bharat (PM-JAY), PM Mudra Yojana, PM Vishwakarma, National Scholarship Portal, PM SVANidhi'}`;

  const contents = [];
  for (const h of history.slice(-6)) {
    const role = h.role === 'user' ? 'user' : 'model';
    const text = String(h.content || '').trim();
    if (!text) continue;
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts[0].text += `\n\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }
  if (contents.length > 0 && contents[0].role !== 'user') contents.shift();
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts[0].text += `\n\n${message}`;
  } else {
    contents.push({ role: 'user', parts: [{ text: message }] });
  }

  const models = [
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
    'gemini-2.5-flash-lite',
    'gemini-pro-latest',
  ];

  for (const model of models) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents,
            systemInstruction: { parts: [{ text: systemText }] },
            generationConfig: { temperature: 0.4, maxOutputTokens: 2048 },
          }),
          signal: controller.signal,
        }
      ).finally(() => clearTimeout(timer));

      if (!gRes.ok) continue;

      const gData = await gRes.json();
      const rawText = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!rawText) continue;

      const slugMatch = rawText.match(/<schemes>(.*?)<\/schemes>/is);
      const rawSlugs = slugMatch
        ? slugMatch[1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
        : [];
      const answer = rawText.replace(/<schemes>.*?<\/schemes>/gis, '').trim();

      const referencedSchemes = [];
      const seen = new Set();

      for (const rawSlug of rawSlugs) {
        const target = SLUG_ALIASES[rawSlug] || rawSlug;
        const found = catalog.find(
          (s) =>
            String(s.slug || '').toLowerCase() === target ||
            String(s.slug || '').toLowerCase().includes(rawSlug) ||
            String(s.name || '').toLowerCase().includes(rawSlug)
        );
        if (found && !seen.has(found.id)) {
          seen.add(found.id);
          referencedSchemes.push(found);
        }
      }

      for (const rel of relevant) {
        if (referencedSchemes.length >= 5) break;
        if (!seen.has(rel.id)) {
          seen.add(rel.id);
          referencedSchemes.push(rel);
        }
      }

      return sendJson(res, 200, {
        answer,
        referencedSchemes,
        profileUpdated: false,
      });
    } catch {
      continue;
    }
  }

  return sendJson(res, 502, { error: 'Gemini AI models temporarily unavailable' });
}

// ── Main Vercel Serverless Router ─────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    setCors(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const { routePath, url } = getRoutePath(req);
  const clean = routePath.replace(/\/+$/, '') || '/';

  // 1. Health Check
  if (clean === '/health' || clean === '/') {
    return sendJson(res, 200, {
      status: 'ok',
      platform: 'vercel',
      geminiConfigured: Boolean(getGeminiKey()),
      sarvamConfigured: Boolean(SARVAM_KEYS.mitraTranslate()),
      timestamp: new Date().toISOString(),
    });
  }

  // 2. Sessions
  if (clean === '/sessions' && req.method === 'POST') {
    return sendJson(res, 200, {
      token: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    });
  }

  // 3. Profile & Survey Draft (Stateless echo)
  if (clean === '/profile') {
    if (req.method === 'GET') return sendJson(res, 200, { profile: null });
    const body = await readJsonBody(req);
    return sendJson(res, 200, { profile: body });
  }

  if (clean === '/survey/draft') {
    if (req.method === 'GET') return sendJson(res, 200, { draft: null });
    const body = await readJsonBody(req);
    return sendJson(res, 200, { draft: body });
  }

  // 4. Schemes Catalog & Recommendations
  if (clean === '/schemes' && req.method === 'GET') {
    const catalog = await getSchemesCatalog(req);
    const category = (url.searchParams.get('category') || '').trim().toLowerCase();
    const state = (url.searchParams.get('state') || '').trim().toLowerCase();
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));

    let items = catalog;
    if (category && category !== 'all') {
      items = items.filter((s) => (s.category || '').toLowerCase() === category);
    }
    if (state && state !== 'all india') {
      items = items.filter((s) => {
        const stList = Array.isArray(s.coveredStates) ? s.coveredStates : [];
        return stList.length === 0 || stList.some((st) => st.toLowerCase() === 'all india' || st.toLowerCase() === state);
      });
    }
    if (search) {
      items = items.filter(
        (s) =>
          (s.name || '').toLowerCase().includes(search) ||
          (s.shortDescription || '').toLowerCase().includes(search) ||
          (s.category || '').toLowerCase().includes(search)
      );
    }

    const total = items.length;
    const offset = (page - 1) * limit;
    return sendJson(res, 200, {
      schemes: items.slice(offset, offset + limit),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
    });
  }

  if (clean.startsWith('/schemes/') && req.method === 'GET') {
    const idOrSlug = decodeURIComponent(clean.replace(/^\/schemes\//, '')).toLowerCase();
    const catalog = await getSchemesCatalog(req);
    const found = catalog.find(
      (s) =>
        String(s.id || '').toLowerCase() === idOrSlug ||
        String(s.slug || '').toLowerCase() === idOrSlug
    );
    if (found) return sendJson(res, 200, found);
    return sendJson(res, 404, { error: 'Scheme not found' });
  }

  if (clean === '/recommendations') {
    return sendJson(res, 200, { recommendations: [] });
  }

  if (clean === '/survey/submit' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, {
      profile: body.profile || body,
      recommendations: [],
    });
  }

  // 5. Saved Schemes & Tracker (Stateless mode keeps browser localStorage authoritative)
  if (clean === '/saved-schemes' || clean.startsWith('/saved-schemes/')) {
    if (req.method === 'GET') return sendJson(res, 200, { stateless: true, savedSchemes: [] });
    return sendJson(res, 200, { stateless: true, saved: true });
  }

  if (clean === '/tracker' || clean.startsWith('/tracker/')) {
    if (req.method === 'GET') return sendJson(res, 200, { stateless: true, applications: [] });
    return sendJson(res, 200, { stateless: true, ok: true });
  }

  // 6. Mitra AI Assistant, TTS & STT
  if (clean === '/assistant/messages') {
    return sendJson(res, 200, { messages: [] });
  }
  if (clean === '/assistant/chat' && req.method === 'POST') {
    return handleAssistantChat(req, res);
  }
  if (clean === '/assistant/tts') {
    return handleTts(req, res, url);
  }
  if (clean === '/assistant/transcribe' && req.method === 'POST') {
    return handleTranscribe(req, res);
  }

  // 7. Live Government Events (MyGov India RSS)
  if (clean === '/events/government' && req.method === 'GET') {
    const eventsPayload = await handleGovtEvents(url);
    return sendJson(res, 200, eventsPayload);
  }

  // 8. Notifications (WhatsApp & SMS)
  if (clean === '/notifications/preferences') {
    if (req.method === 'GET') {
      return sendJson(res, 200, {
        stateless: true,
        phone_number: url.searchParams.get('phone') || '',
        channel_whatsapp: true,
        channel_sms: true,
        notify_tracker_updates: true,
        notify_deadlines: true,
        notify_new_schemes: false,
        preferred_language: 'hi-IN',
      });
    }
    const body = await readJsonBody(req);
    return sendJson(res, 200, body);
  }

  if (clean === '/notifications/send' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const out = await handleSendNotification(body);
    return sendJson(res, out.status, out.data);
  }

  if (clean === '/notifications/tracker-alert' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const out = await handleSendNotification({
      phone_number: body.phone_number,
      channels: body.channels || ['whatsapp', 'sms'],
      template_type: 'tracker_update',
      lang_code: body.lang_code || 'hi-IN',
      data: {
        scheme_name: body.scheme_name || 'Government Scheme',
        status: body.status || 'Updated',
        notes: body.notes || '',
        portal_url: body.portal_url || 'https://www.myscheme.gov.in',
      },
    });
    return sendJson(res, out.status, out.data);
  }

  if (clean === '/notifications/logs' && req.method === 'GET') {
    return sendJson(res, 200, []);
  }

  // 9. Authentication & OTP
  if (clean === '/auth/send-otp' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!email) return sendJson(res, 400, { error: 'Email is required' });
    return sendJson(res, 200, {
      message: `Verification code generated for ${email}. (Demo OTP: 123456)`,
      email,
      purpose: body.purpose || 'login',
      expiresInMinutes: 10,
      devOtp: '123456',
      isSmtpConfigured: false,
    });
  }

  if (clean === '/auth/verify-otp' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const otp = String(body.otp || '').trim();
    if (otp !== '123456') {
      return sendJson(res, 400, { error: 'Incorrect verification code. Please enter code 123456.' });
    }
    const name = String(body.name || email.split('@')[0] || 'Citizen').trim();
    return sendJson(res, 200, {
      message: 'Verification successful.',
      user: {
        id: `usr-${Date.now()}`,
        name,
        email,
        isLoggedIn: true,
        avatarUrl: `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(name)}`,
      },
    });
  }

  if (clean === '/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!email) return sendJson(res, 400, { error: 'Email is required' });
    const name = email.split('@')[0] || 'Citizen';
    return sendJson(res, 200, {
      message: 'Login successful.',
      user: {
        id: `usr-${Date.now()}`,
        name,
        email,
        isLoggedIn: true,
      },
    });
  }

  if (clean === '/auth/me') {
    return sendJson(res, 200, { user: null });
  }

  if (clean === '/auth/logout' && req.method === 'POST') {
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: `Unknown API route: ${clean}` });
}
