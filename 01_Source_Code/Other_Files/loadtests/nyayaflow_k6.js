import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const SCENARIO = (__ENV.SCENARIO || 'all').toLowerCase();
const AUTH_EMAIL = __ENV.AUTH_EMAIL || '';
const AUTH_PASSWORD = __ENV.AUTH_PASSWORD || '';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';

const healthyResponses = new Counter('nyayaflow_healthy_2xx');
const rateLimited429 = new Counter('nyayaflow_rate_limited_429');
const loadShed503 = new Counter('nyayaflow_load_shed_503');
const serverFailures = new Counter('nyayaflow_server_errors');

const ALL_SCENARIOS = {
  read_mix: {
    executor: 'constant-vus',
    vus: 40,
    duration: '15s',
    exec: 'readWorkload',
  },
  write_pipeline: {
    executor: 'constant-vus',
    vus: 15,
    duration: '15s',
    startTime: '16s',
    exec: 'writeWorkload',
  },
  district_surge: {
    executor: 'constant-vus',
    vus: 150,
    duration: '15s',
    startTime: '32s',
    exec: 'surgeWorkload',
  },
};

const CAPACITY_RAMP = {
  capacity_ramp: {
    executor: 'ramping-vus',
    startVUs: 10,
    stages: [
      { duration: '15s', target: 25 },
      { duration: '15s', target: 50 },
      { duration: '15s', target: 100 },
      { duration: '15s', target: 200 },
      { duration: '10s', target: 0 },
    ],
    exec: 'surgeWorkload',
  },
};

export const options = {
  scenarios:
    SCENARIO === 'read'
      ? { read_mix: { ...ALL_SCENARIOS.read_mix, startTime: '0s' } }
      : SCENARIO === 'write'
      ? { write_pipeline: { ...ALL_SCENARIOS.write_pipeline, startTime: '0s' } }
      : SCENARIO === 'surge'
      ? { district_surge: { ...ALL_SCENARIOS.district_surge, startTime: '0s' } }
      : SCENARIO === 'capacity'
      ? CAPACITY_RAMP
      : ALL_SCENARIOS,
};

const PUBLIC_READ_PATHS = [
  '/api/v1/health',
  '/api/v1/categories',
  '/api/v1/departments',
  '/api/v1/traces',
];

const AUTH_READ_PATHS = [
  '/api/v1/health',
  '/api/v1/grievances',
  '/api/v1/categories',
  '/api/v1/intelligence/bottlenecks',
  '/api/v1/traces',
];

const CATS = ['C009', 'C005', 'C008', 'C010', 'C003'];
const TALUKAS = ['Nanded', 'Mudkhed', 'Bhokar', 'Hadgaon', 'Degloor'];

function syntheticCitizenIp(vu, iter) {
  return `10.${(vu % 200) + 1}.${Math.floor(iter / 200) % 200}.${(iter % 250) + 1}`;
}

function recordOutcome(res) {
  if (res.status >= 200 && res.status < 300) {
    healthyResponses.add(1);
  } else if (res.status === 429) {
    rateLimited429.add(1);
  } else if (res.status === 503) {
    loadShed503.add(1);
  } else {
    serverFailures.add(1);
  }
}

export function setup() {
  if (AUTH_TOKEN) {
    return { token: AUTH_TOKEN };
  }
  if (AUTH_EMAIL && AUTH_PASSWORD) {
    const loginRes = http.post(
      `${BASE_URL}/api/v1/auth/login`,
      JSON.stringify({ email: AUTH_EMAIL, password: AUTH_PASSWORD }),
      { headers: { 'Content-Type': 'application/json' }, timeout: '10s' }
    );
    if (loginRes.status === 200) {
      const parsed = loginRes.json();
      if (parsed && parsed.token) {
        return { token: parsed.token };
      }
    }
    throw new Error(`k6 login failed (HTTP ${loginRes.status}): ${loginRes.body}`);
  }
  return { token: '' };
}

export function readWorkload(data) {
  const paths = data && data.token ? AUTH_READ_PATHS : PUBLIC_READ_PATHS;
  const path = paths[__ITER % paths.length];
  const headers = { 'X-Forwarded-For': syntheticCitizenIp(__VU, __ITER) };
  if (data && data.token) {
    headers.Authorization = `Bearer ${data.token}`;
  }
  const res = http.get(`${BASE_URL}${path}`, { headers, timeout: '8s' });
  recordOutcome(res);
  check(res, {
    'read healthy (200) or throttled (429/503)': (r) => [200, 429, 503].includes(r.status),
    'zero 5xx crashes': (r) => r.status !== 0 && r.status < 500 || r.status === 503,
  });
}

export function writeWorkload(data) {
  const idx = (__VU + __ITER) % CATS.length;
  const payload = JSON.stringify({
    citizen_session_id: `CIT-K6-${__VU}-${__ITER}`,
    citizen_name: 'Kiran Deshmukh',
    citizen_contact: '9822001122',
    original_text: 'वजीराबाद मध्ये पथदिवे व पाणी पुरवठा समस्या आहे.',
    citizen_confirmed: true,
    normalized_english_query: `Civic complaint sample ${idx} streetlight water supply in ${TALUKAS[idx]}`,
    ai_summary: `Civic complaint ${idx} in ${TALUKAS[idx]}`,
    language: 'mr',
    category_id: CATS[idx],
    taluka: TALUKAS[idx],
    locality: `${TALUKAS[idx]} Town`,
    urgency: 'Medium',
    sentiment: 'Frustrated',
  });

  const headers = {
    'Content-Type': 'application/json',
    'X-Forwarded-For': syntheticCitizenIp(__VU, __ITER),
  };
  if (data && data.token) {
    headers.Authorization = `Bearer ${data.token}`;
  }

  const res = http.post(`${BASE_URL}/api/v1/grievances`, payload, {
    headers,
    timeout: '10s',
  });
  recordOutcome(res);

  check(res, {
    'write accepted (201) or cleanly throttled (429/503)': (r) =>
      r.status === 201 || r.status === 429 || r.status === 503,
    'zero 500/502/504 crashes': (r) =>
      r.status !== 500 && r.status !== 502 && r.status !== 504 && r.status !== 0,
  });
}

export function surgeWorkload(data) {
  const ip = syntheticCitizenIp(__VU, __ITER);
  const headers = { 'X-Forwarded-For': ip };
  if (data && data.token) {
    headers.Authorization = `Bearer ${data.token}`;
  }

  let res;
  if (data && data.token && __ITER % 5 === 0) {
    res = http.post(
      `${BASE_URL}/api/v1/grievances`,
      JSON.stringify({
        citizen_session_id: `CIT-SURGE-${__VU}-${__ITER}`,
        original_text: 'वजीराबाद मध्ये पथदिवे बंद आहेत',
        citizen_confirmed: true,
        normalized_english_query: 'Streetlights outage in Vazirabad Nanded causing darkness',
        language: 'mr',
        category_id: 'C009',
        taluka: 'Nanded',
        locality: 'Vazirabad',
        urgency: 'Medium',
        sentiment: 'Frustrated',
      }),
      {
        headers: { ...headers, 'Content-Type': 'application/json' },
        timeout: '8s',
      }
    );
  } else {
    const readPath = data && data.token ? '/api/v1/grievances' : '/api/v1/categories';
    res = http.get(`${BASE_URL}${readPath}`, { headers, timeout: '8s' });
  }

  recordOutcome(res);
  check(res, {
    'graceful outcome (200/201/429/503)': (r) => [200, 201, 429, 503].includes(r.status),
    'zero timeouts or 500/502/504': (r) =>
      r.status !== 0 && r.status !== 500 && r.status !== 502 && r.status !== 504,
  });
  sleep(0.01);
}
