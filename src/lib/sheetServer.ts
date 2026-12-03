import crypto from 'node:crypto';
import { extractGoogleSheetInfo, parseCsvText } from './sheetParser.ts';

export interface PublicSheetFetchResult {
  spreadsheetId: string;
  gid: string | null;
  rows: string[][];
  dailyRows?: string[][] | null;
  monthlyRows?: string[][] | null;
  fetchedAt: string;
  authMode?: 'service-account' | 'public-csv';
  cached?: boolean;
}

interface ServiceAccountCreds {
  clientEmail: string;
  privateKey: string;
}

const FIREBASE_PROJECT_ID = 'gen-lang-client-0455817746';
const ALLOWED_EMAIL_DOMAIN = 'dplusonline.net';
const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null =
  null;

function decodeBase64UrlJson<T>(segment: string): T {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const json = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(json) as T;
}

async function getFirebasePublicCerts(
  forceRefresh = false
): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }

  const res = await fetch(FIREBASE_CERTS_URL, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Unable to fetch Google Auth certificates (HTTP ${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = {
    certs,
    expiresAt: now + Math.max(60, maxAgeSec) * 1000,
  };
  return certs;
}

export class AuthHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function verifyCompanyFirebaseToken(
  authHeaderValue: string | string[] | undefined
): Promise<{ email: string; uid: string }> {
  const rawHeader = Array.isArray(authHeaderValue)
    ? authHeaderValue[0] || ''
    : authHeaderValue || '';
  const match = rawHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    throw new AuthHttpError(
      401,
      `Authentication required. Sign in with an @${ALLOWED_EMAIL_DOMAIN} Google account.`
    );
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AuthHttpError(401, 'Invalid authentication token format.');
  }

  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    email?: string;
    email_verified?: boolean;
  };

  try {
    header = decodeBase64UrlJson(parts[0]);
    payload = decodeBase64UrlJson(parts[1]);
  } catch {
    throw new AuthHttpError(401, 'Unable to decode authentication token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new AuthHttpError(401, 'Unsupported authentication token algorithm.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== expectedIssuer ||
    !payload.sub ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    throw new AuthHttpError(401, 'Session expired or invalid. Please sign in again.');
  }

  let certs = await getFirebasePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await getFirebasePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new AuthHttpError(401, 'Unable to match signing key for session token.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sig = Buffer.from(
    parts[2].replace(/-/g, '+').replace(/_/g, '/'),
    'base64'
  );
  if (!verifier.verify(pem, sig)) {
    throw new AuthHttpError(401, 'Invalid session token signature.');
  }

  const email = (payload.email || '').trim().toLowerCase();
  const atIndex = email.lastIndexOf('@');
  const domain = atIndex > 0 ? email.slice(atIndex + 1) : '';
  if (domain !== ALLOWED_EMAIL_DOMAIN || payload.email_verified !== true) {
    throw new AuthHttpError(
      403,
      `Access denied for ${email || 'this account'}. Only @${ALLOWED_EMAIL_DOMAIN} Google accounts are permitted.`
    );
  }

  return { email, uid: payload.sub };
}

let cachedToken: { token: string; expiresAt: number; email: string } | null =
  null;

function parseServiceAccountFromEnv(): ServiceAccountCreds | null {
  const rawJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const jsonStr = rawJson.startsWith('{')
        ? rawJson
        : Buffer.from(rawJson, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonStr) as {
        client_email?: string;
        private_key?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        return {
          clientEmail: parsed.client_email.trim(),
          privateKey: parsed.private_key.replace(/\\n/g, '\n'),
        };
      }
    } catch {
      // Fall through to individual env vars
    }
  }

  const email = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  if (email && key) {
    return {
      clientEmail: email,
      privateKey: key.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

export function hasServiceAccountCredentials(): boolean {
  return parseServiceAccountFromEnv() !== null;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getServiceAccountAccessToken(
  creds: ServiceAccountCreds
): Promise<string> {
  const now = Date.now();
  if (
    cachedToken &&
    cachedToken.email === creds.clientEmail &&
    cachedToken.expiresAt - 60_000 > now
  ) {
    return cachedToken.token;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = toBase64Url(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      exp,
      iat,
    })
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = toBase64Url(signer.sign(creds.privateKey));
  const jwt = `${signingInput}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
    cache: 'no-store',
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description ||
        tokenData.error ||
        `Google Service Account token request failed (HTTP ${tokenRes.status}).`
    );
  }

  cachedToken = {
    token: tokenData.access_token,
    expiresAt: now + (tokenData.expires_in ?? 3600) * 1000,
    email: creds.clientEmail,
  };

  return tokenData.access_token;
}

interface CachedSheetMeta {
  sheets: Array<{ sheetId?: number; title: string }>;
  expiresAt: number;
}

interface CachedSheetResponse {
  result: PublicSheetFetchResult;
  expiresAt: number;
}

const META_CACHE_TTL_MS = 10 * 60 * 1000;
const SHEET_CACHE_TTL_MS = 45 * 1000;
const MAX_CACHE_ENTRIES = 50;

const spreadsheetMetaCache = new Map<string, CachedSheetMeta>();
const sheetResponseCache = new Map<string, CachedSheetResponse>();
const inFlightRequests = new Map<string, Promise<PublicSheetFetchResult>>();

function pruneMapIfNeeded<K, V>(map: Map<K, V>, maxEntries = MAX_CACHE_ENTRIES) {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

async function getSpreadsheetTabsMeta(params: {
  spreadsheetId: string;
  accessToken: string;
  creds: ServiceAccountCreds;
  forceRefresh?: boolean;
}): Promise<Array<{ sheetId?: number; title: string }>> {
  const now = Date.now();
  const cached = spreadsheetMetaCache.get(params.spreadsheetId);
  if (!params.forceRefresh && cached && cached.expiresAt > now) {
    return cached.sheets;
  }

  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    params.spreadsheetId
  )}?fields=sheets.properties(sheetId,title)`;

  const metaRes = await fetch(metaUrl, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    cache: 'no-store',
  });

  if (!metaRes.ok) {
    const errBody = (await metaRes.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    if (metaRes.status === 403 || metaRes.status === 404) {
      throw new Error(
        `Service Account (${params.creds.clientEmail}) cannot access this sheet. Share the Google Sheet with ${params.creds.clientEmail} as Viewer.`
      );
    }
    throw new Error(
      errBody?.error?.message ||
        `Google Sheets API metadata error (HTTP ${metaRes.status}).`
    );
  }

  const metaJson = (await metaRes.json()) as {
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };
  const sheets = (Array.isArray(metaJson.sheets) ? metaJson.sheets : [])
    .map((s) => ({
      sheetId: s.properties?.sheetId,
      title: (s.properties?.title || '').trim(),
    }))
    .filter((s) => Boolean(s.title));

  pruneMapIfNeeded(spreadsheetMetaCache);
  spreadsheetMetaCache.set(params.spreadsheetId, {
    sheets,
    expiresAt: now + META_CACHE_TTL_MS,
  });

  return sheets;
}

function findMatchingTabTitle(
  sheets: Array<{ sheetId?: number; title: string }>,
  requestedName?: string
): string | null {
  const target = requestedName?.trim();
  if (!target) return null;
  const exact = sheets.find((s) => s.title === target);
  if (exact) return exact.title;
  const lower = target.toLowerCase();
  const ci = sheets.find((s) => s.title.toLowerCase() === lower);
  return ci ? ci.title : null;
}

function normalizeMatrix(values?: unknown[][]): string[][] {
  if (!Array.isArray(values)) return [];
  return values.map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : []
  );
}

async function fetchSheetViaServiceAccount(params: {
  spreadsheetId: string;
  gid: string | null;
  sheetName?: string;
  dailySheet?: string;
  monthlySheet?: string;
  bundle?: boolean;
  forceRefresh?: boolean;
  creds: ServiceAccountCreds;
}): Promise<PublicSheetFetchResult> {
  const accessToken = await getServiceAccountAccessToken(params.creds);
  const needsMeta =
    !params.sheetName?.trim() ||
    Boolean(params.bundle && (params.dailySheet || params.monthlySheet));

  let sheets: Array<{ sheetId?: number; title: string }> = [];
  if (needsMeta) {
    sheets = await getSpreadsheetTabsMeta({
      spreadsheetId: params.spreadsheetId,
      accessToken,
      creds: params.creds,
      forceRefresh: params.forceRefresh,
    });
  }

  let primaryTab = params.sheetName?.trim() || '';
  if (!primaryTab) {
    if (params.gid) {
      const byGid = sheets.find((s) => String(s.sheetId ?? '') === params.gid);
      primaryTab = byGid?.title || '';
    }
    if (!primaryTab) {
      primaryTab = sheets[0]?.title || 'Sheet1';
    }
  }

  const resolvedDailyTab = params.bundle
    ? findMatchingTabTitle(sheets, params.dailySheet)
    : null;
  const resolvedMonthlyTab = params.bundle
    ? findMatchingTabTitle(sheets, params.monthlySheet)
    : null;

  const ranges: { key: 'primary' | 'daily' | 'monthly'; range: string }[] = [
    {
      key: 'primary',
      range: `'${primaryTab.replace(/'/g, "''")}'!A1:Z5000`,
    },
  ];
  if (resolvedDailyTab) {
    ranges.push({
      key: 'daily',
      range: `'${resolvedDailyTab.replace(/'/g, "''")}'!A1:Z5000`,
    });
  }
  if (resolvedMonthlyTab) {
    ranges.push({
      key: 'monthly',
      range: `'${resolvedMonthlyTab.replace(/'/g, "''")}'!A1:Z5000`,
    });
  }

  const batchParams = new URLSearchParams();
  for (const item of ranges) {
    batchParams.append('ranges', item.range);
  }

  const batchUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    params.spreadsheetId
  )}/values:batchGet?${batchParams.toString()}`;

  const valuesRes = await fetch(batchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  });

  if (!valuesRes.ok) {
    const errBody = (await valuesRes.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    if (valuesRes.status === 403) {
      throw new Error(
        `Service Account (${params.creds.clientEmail}) needs Viewer permission on this Google Sheet.`
      );
    }
    throw new Error(
      errBody?.error?.message ||
        `Unable to read tab "${primaryTab}" (HTTP ${valuesRes.status}).`
    );
  }

  const batchJson = (await valuesRes.json()) as {
    valueRanges?: Array<{ values?: unknown[][] }>;
  };
  const valueRanges = Array.isArray(batchJson.valueRanges)
    ? batchJson.valueRanges
    : [];

  let rows: string[][] = [];
  let dailyRows: string[][] | null = null;
  let monthlyRows: string[][] | null = null;

  ranges.forEach((item, idx) => {
    const matrix = normalizeMatrix(valueRanges[idx]?.values);
    if (item.key === 'primary') rows = matrix;
    else if (item.key === 'daily') dailyRows = matrix.length > 0 ? matrix : null;
    else if (item.key === 'monthly')
      monthlyRows = matrix.length > 0 ? matrix : null;
  });

  if (rows.length === 0) {
    throw new Error(`Tab "${primaryTab}" appears to be empty.`);
  }

  return {
    spreadsheetId: params.spreadsheetId,
    gid: params.gid,
    rows,
    ...(params.bundle ? { dailyRows, monthlyRows } : {}),
    fetchedAt: new Date().toISOString(),
    authMode: 'service-account',
  };
}

async function fetchPublicCsvTab(params: {
  spreadsheetId: string;
  gid: string | null;
  publishedUrl: string | null;
  sheetName?: string;
}): Promise<string[][]> {
  const cacheBust = Date.now();
  let exportUrl: string;

  if (params.publishedUrl) {
    exportUrl = `${params.publishedUrl}&_ts=${cacheBust}`;
  } else if (params.sheetName && params.sheetName.trim()) {
    exportUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
      params.spreadsheetId
    )}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(params.sheetName.trim())}&_ts=${cacheBust}`;
  } else if (params.gid) {
    exportUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
      params.spreadsheetId
    )}/export?format=csv&gid=${encodeURIComponent(params.gid)}&_ts=${cacheBust}`;
  } else {
    exportUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
      params.spreadsheetId
    )}/export?format=csv&_ts=${cacheBust}`;
  }

  const response = await fetch(exportUrl, {
    headers: {
      'User-Agent': 'Insight-Dashboard/1.0',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
    },
    cache: 'no-store',
    redirect: 'follow',
  });

  if (!response.ok) {
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 404
    ) {
      throw new Error(
        'Cannot read this Google Sheet publicly. Either share it with "Anyone with the link can view", configure a Google Service Account on Vercel, or use "Sign in with Google".'
      );
    }
    throw new Error(`Google Sheets returned HTTP ${response.status}.`);
  }

  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();

  if (
    contentType.includes('text/html') ||
    text.trimStart().startsWith('<!DOCTYPE') ||
    text.trimStart().startsWith('<html')
  ) {
    throw new Error(
      'This Google Sheet is private. Configure Google Service Account env vars on Vercel, set Share to "Anyone with the link can view", or click "Sign in with Google".'
    );
  }

  return parseCsvText(text);
}

export async function fetchPublicGoogleSheet(params: {
  urlOrId: string;
  sheetName?: string;
  gid?: string;
  dailySheet?: string;
  monthlySheet?: string;
  bundle?: boolean;
  forceRefresh?: boolean;
}): Promise<PublicSheetFetchResult> {
  const {
    spreadsheetId,
    gid: extractedGid,
    publishedUrl,
  } = extractGoogleSheetInfo(params.urlOrId);
  if (!spreadsheetId) {
    throw new Error(
      'Invalid Google Sheet link or ID. Paste a link like https://docs.google.com/spreadsheets/d/...'
    );
  }

  const resolvedGid = params.gid || extractedGid;
  const cacheKey = JSON.stringify({
    spreadsheetId,
    gid: resolvedGid || '',
    sheetName: params.sheetName || '',
    dailySheet: params.bundle ? params.dailySheet || '' : '',
    monthlySheet: params.bundle ? params.monthlySheet || '' : '',
    bundle: Boolean(params.bundle),
  });

  const now = Date.now();
  if (!params.forceRefresh) {
    const cached = sheetResponseCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return { ...cached.result, cached: true };
    }
    const pending = inFlightRequests.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const runFetch = async (): Promise<PublicSheetFetchResult> => {
    const serviceCreds = parseServiceAccountFromEnv();
    let result: PublicSheetFetchResult;

    if (serviceCreds && !publishedUrl) {
      result = await fetchSheetViaServiceAccount({
        spreadsheetId,
        gid: resolvedGid,
        sheetName: params.sheetName,
        dailySheet: params.dailySheet,
        monthlySheet: params.monthlySheet,
        bundle: params.bundle,
        forceRefresh: params.forceRefresh,
        creds: serviceCreds,
      });
    } else if (params.bundle) {
      const [primaryRes, dailyRes, monthlyRes] = await Promise.allSettled([
        fetchPublicCsvTab({
          spreadsheetId,
          gid: resolvedGid,
          publishedUrl,
          sheetName: params.sheetName,
        }),
        params.dailySheet
          ? fetchPublicCsvTab({
              spreadsheetId,
              gid: null,
              publishedUrl: null,
              sheetName: params.dailySheet,
            })
          : Promise.resolve([]),
        params.monthlySheet
          ? fetchPublicCsvTab({
              spreadsheetId,
              gid: null,
              publishedUrl: null,
              sheetName: params.monthlySheet,
            })
          : Promise.resolve([]),
      ]);

      if (primaryRes.status === 'rejected') {
        throw primaryRes.reason;
      }
      if (primaryRes.value.length === 0) {
        throw new Error('The Google Sheet appears to be empty.');
      }

      result = {
        spreadsheetId,
        gid: resolvedGid,
        rows: primaryRes.value,
        dailyRows:
          dailyRes.status === 'fulfilled' && dailyRes.value.length > 0
            ? dailyRes.value
            : null,
        monthlyRows:
          monthlyRes.status === 'fulfilled' && monthlyRes.value.length > 0
            ? monthlyRes.value
            : null,
        fetchedAt: new Date().toISOString(),
        authMode: 'public-csv',
      };
    } else {
      const rows = await fetchPublicCsvTab({
        spreadsheetId,
        gid: resolvedGid,
        publishedUrl,
        sheetName: params.sheetName,
      });
      if (rows.length === 0) {
        throw new Error('The Google Sheet appears to be empty.');
      }
      result = {
        spreadsheetId,
        gid: resolvedGid,
        rows,
        fetchedAt: new Date().toISOString(),
        authMode: 'public-csv',
      };
    }

    pruneMapIfNeeded(sheetResponseCache);
    sheetResponseCache.set(cacheKey, {
      result,
      expiresAt: Date.now() + SHEET_CACHE_TTL_MS,
    });
    return { ...result, cached: false };
  };

  if (params.forceRefresh) {
    return runFetch();
  }

  const promise = runFetch().finally(() => {
    inFlightRequests.delete(cacheKey);
  });
  inFlightRequests.set(cacheKey, promise);
  return promise;
}
