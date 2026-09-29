/**
 * LocalHandlers - deterministic answers produced entirely on this machine.
 *
 * Every function here is pure with respect to the process: no model, no network,
 * no filesystem scan, no knowledge base, no security engine, no relay. That is
 * the whole point of the Phase 72 fast path.
 *
 * Handlers return a structured FastResult so diagnostics can prove which
 * subsystem (or none) was used.
 */

import {
  ClockReading,
  Clock,
  formatDate,
  formatDay,
  formatTime,
  readClock,
  readClockInZone,
  readClockOffset,
  resolveZone,
} from './time-service';
import { evaluateExpression, formatNumber, MathError, normalizeSpokenMath } from './safe-math';

export type LocalOperation =
  | 'TIME'
  | 'DATE'
  | 'DAY'
  | 'RELATIVE_DATE'
  | 'TIME_IN_ZONE'
  | 'CALCULATOR'
  | 'GREETING'
  | 'FAREWELL'
  | 'CONVERSION'
  | 'DEFINITION';

export interface FastResult {
  operation: LocalOperation;
  /** The user-facing sentence. Never contains technical internals. */
  answer: string;
  /** Always false for local results - kept explicit for diagnostics. */
  modelUsed: false;
  /** Always empty for local results. */
  toolsUsed: string[];
  /** Extra context for diagnostics only, never rendered in chat. */
  detail?: string;
}

function ok(operation: LocalOperation, answer: string, detail?: string): FastResult {
  return { operation, answer, modelUsed: false, toolsUsed: detail ? [] : [], ...(detail ? { detail } : {}) };
}

// ---------------------------------------------------------------- time / date

export function handleTime(reading: ClockReading = readClock()): FastResult {
  return ok('TIME', formatTime(reading), reading.timeZone);
}

export function handleDate(reading: ClockReading = readClock()): FastResult {
  return ok('DATE', formatDate(reading), reading.timeZone);
}

export function handleDay(reading: ClockReading = readClock()): FastResult {
  return ok('DAY', formatDay(reading), reading.timeZone);
}

/** "tomorrow" / "yesterday" / "in 3 days" - still the local OS clock. */
export function handleRelativeDate(days: number, reading: ClockReading = readClockOffset(days)): FastResult {
  const word = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : 'That day';
  return ok('RELATIVE_DATE', `${word} is ${reading.longDate}.`, `offset=${days}`);
}

/**
 * "What time is it in London?" - resolves the zone, and when the zone cannot be
 * resolved it answers with the LOCAL time instead of failing. The spec forbids
 * hanging on missing timezone data.
 */
export function handleTimeInZone(zoneInput: string, now: Clock = Date.now): FastResult {
  const zone = resolveZone(zoneInput);
  if (zone) {
    const reading = readClockInZone(zone, now);
    if (reading) {
      return ok('TIME_IN_ZONE', `It is ${reading.time12} ${reading.meridiem} in ${zoneInput.trim()}.`, zone);
    }
  }
  const local = readClock(now);
  return ok(
    'TIME_IN_ZONE',
    `It is ${local.time12} ${local.meridiem} here. I could not resolve the timezone for "${zoneInput.trim()}", so this is your local time.`,
    'zone-unresolved'
  );
}

// ------------------------------------------------------------------- calculator

/**
 * Evaluates a simple arithmetic expression locally.
 * Throws MathError when the expression is not something we can safely compute -
 * the router then routes the question to the AI path instead of guessing.
 */
export function handleCalculation(input: string): FastResult {
  const cleaned = normalizeSpokenMath(input).replace(/[?=]/g, '').trim();
  const value = evaluateExpression(cleaned);
  const answer = formatNumber(value);
  return ok('CALCULATOR', answer, cleaned);
}

/** Non-throwing calculator used by the router's probing logic. */
export function tryHandleCalculation(input: string): FastResult | null {
  try {
    return handleCalculation(input);
  } catch (err) {
    if (err instanceof MathError) return null;
    throw err;
  }
}

/** "20% of 500" / "what is 15 percent of 80" - a common enough shape to be local. */
export function tryHandlePercent(input: string): FastResult | null {
  const m = input.match(
    /(-?\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:of|from|out of)\s*(-?\d+(?:\.\d+)?)/i
  );
  if (!m) return null;
  const percent = Number(m[1]);
  const base = Number(m[2]);
  if (!Number.isFinite(percent) || !Number.isFinite(base)) return null;
  const answer = formatNumber((percent / 100) * base);
  return ok('CALCULATOR', answer, `percent ${m[1]} of ${m[2]}`);
}

// ------------------------------------------------------------------- conversions

interface UnitDef {
  /** Factor to the category base unit. */
  toBase: number;
  fromBase: number;
}

/** Length in metres. */
const LENGTH: Record<string, UnitDef> = {
  mm: { toBase: 0.001, fromBase: 1 },
  cm: { toBase: 0.01, fromBase: 1 },
  m: { toBase: 1, fromBase: 1 },
  km: { toBase: 1000, fromBase: 1 },
  mi: { toBase: 1609.344, fromBase: 1 },
  yd: { toBase: 0.9144, fromBase: 1 },
  ft: { toBase: 0.3048, fromBase: 1 },
  in: { toBase: 0.0254, fromBase: 1 },
};

/** Mass in kilograms. */
const MASS: Record<string, UnitDef> = {
  mg: { toBase: 0.000001, fromBase: 1 },
  g: { toBase: 0.001, fromBase: 1 },
  kg: { toBase: 1, fromBase: 1 },
  t: { toBase: 1000, fromBase: 1 },
  lb: { toBase: 0.45359237, fromBase: 1 },
  oz: { toBase: 0.028349523125, fromBase: 1 },
};

/** Data in bytes. */
const DATA: Record<string, UnitDef> = {
  b: { toBase: 1, fromBase: 1 },
  kb: { toBase: 1e3, fromBase: 1 },
  mb: { toBase: 1e6, fromBase: 1 },
  gb: { toBase: 1e9, fromBase: 1 },
  tb: { toBase: 1e12, fromBase: 1 },
  kib: { toBase: 1024, fromBase: 1 },
  mib: { toBase: 1024 ** 2, fromBase: 1 },
  gib: { toBase: 1024 ** 3, fromBase: 1 },
  tib: { toBase: 1024 ** 4, fromBase: 1 },
};

/** Time in seconds. */
const DURATION: Record<string, UnitDef> = {
  ms: { toBase: 0.001, fromBase: 1 },
  s: { toBase: 1, fromBase: 1 },
  sec: { toBase: 1, fromBase: 1 },
  secs: { toBase: 1, fromBase: 1 },
  second: { toBase: 1, fromBase: 1 },
  seconds: { toBase: 1, fromBase: 1 },
  min: { toBase: 60, fromBase: 1 },
  mins: { toBase: 60, fromBase: 1 },
  minute: { toBase: 60, fromBase: 1 },
  minutes: { toBase: 60, fromBase: 1 },
  h: { toBase: 3600, fromBase: 1 },
  hr: { toBase: 3600, fromBase: 1 },
  hrs: { toBase: 3600, fromBase: 1 },
  hour: { toBase: 3600, fromBase: 1 },
  hours: { toBase: 3600, fromBase: 1 },
  day: { toBase: 86400, fromBase: 1 },
  days: { toBase: 86400, fromBase: 1 },
  week: { toBase: 604800, fromBase: 1 },
  weeks: { toBase: 604800, fromBase: 1 },
};

const CATEGORIES: Array<[string, Record<string, UnitDef>]> = [
  ['length', LENGTH],
  ['mass', MASS],
  ['data', DATA],
  ['duration', DURATION],
];

const UNIT_ALIASES: Record<string, string> = {
  meter: 'm',
  meters: 'm',
  metre: 'm',
  metres: 'm',
  centimeter: 'cm',
  centimeters: 'cm',
  centimetre: 'cm',
  centimetres: 'cm',
  kilometer: 'km',
  kilometers: 'km',
  kilometre: 'km',
  kilometres: 'km',
  mile: 'mi',
  miles: 'mi',
  yard: 'yd',
  yards: 'yd',
  foot: 'ft',
  feet: 'ft',
  inch: 'in',
  inches: 'in',
  gram: 'g',
  grams: 'g',
  kilogram: 'kg',
  kilograms: 'kg',
  tonne: 't',
  tonnes: 't',
  pound: 'lb',
  pounds: 'lb',
  ounce: 'oz',
  ounces: 'oz',
  bytes: 'b',
  byte: 'b',
  kilobytes: 'kb',
  megabytes: 'mb',
  gigabytes: 'gb',
  terabytes: 'tb',
};

function canonicalUnit(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/\.$/, '');
  if (UNIT_ALIASES[key]) return UNIT_ALIASES[key];
  // Accept plurals for a few families ("meters" handled above; "days" above).
  return key;
}

/**
 * "Convert 10 meters to centimeters" -> "10 meters is 1,000 centimeters."
 * Returns null when the input is not a simple two-unit conversion, so the
 * router can fall through to the AI rather than fabricate a unit.
 */
export function tryHandleConversion(input: string): FastResult | null {
  const m = input.match(
    /(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*(?:in)?to\s*([a-zA-Z]+)/i
  );
  if (!m) return null;
  const amount = Number(m[1]);
  if (!Number.isFinite(amount)) return null;
  const fromRaw = canonicalUnit(m[2]);
  const toRaw = canonicalUnit(m[3]);
  if (!fromRaw || !toRaw || fromRaw === toRaw) return null;

  for (const [category, table] of CATEGORIES) {
    const from = table[fromRaw];
    const to = table[toRaw];
    if (from && to) {
      const inBase = amount * from.toBase;
      const result = (inBase / to.toBase) * to.fromBase;
      const answer = formatNumber(result).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return ok('CONVERSION', `${m[1]} ${m[2].toLowerCase()} is ${answer} ${m[3].toLowerCase()}.`, category);
    }
  }
  return null;
}

// ------------------------------------------------------------------- greetings

const GREETING_PATTERNS: Array<[RegExp, (h: ClockReading) => string]> = [
  [/^\s*(?:good\s+)?(morning|afternoon|evening|night)\b/i, (h) => {
    const part = h.hour12 < 12 ? 'morning' : h.hour12 < 18 ? 'afternoon' : 'evening';
    return `Good ${part}! How can I help?`;
  }],
  [/^\s*(hi|hey|hello|yo|sup|howdy|good day|namaste|habari|mugenda)\b/i, (h) => {
    const part = h.hour12 < 12 ? 'morning' : h.hour12 < 18 ? 'afternoon' : 'evening';
    return `Hello! Good ${part}. How can I help?`;
  }],
  [/^\s*how are you\b/i, () => "I'm running well, thank you. How can I help?"],
  [/^\s*(thanks|thank you|thankyou|thx|appreciate it|murakoze|cyaneze)\b/i, () => "You're welcome."],
  [/^\s*(cheers|nice one|cool|great|awesome|perfect|got it|ok|okay|understood)\b/i, () => 'Noted.'],
];

export function tryHandleGreeting(input: string, reading: ClockReading = readClock()): FastResult | null {
  for (const [re, build] of GREETING_PATTERNS) {
    if (re.test(input)) return ok('GREETING', build(reading), re.source.slice(0, 40));
  }
  return null;
}

const FAREWELL_PATTERNS: Array<[RegExp, string]> = [
  [/\b(goodbye|good bye|bye|see you|see ya|farewell|goodnight|good night|i'?m off|that'?s all)\b/i, 'Goodbye! Come back whenever you need me.'],
  [/\b(stop|never ?mind|nevermind|cancel that)\b/i, "Okay, stopped."],
];

export function tryHandleFarewell(input: string): FastResult | null {
  for (const [re, answer] of FAREWELL_PATTERNS) {
    if (re.test(input.trim())) return ok('FAREWELL', answer);
  }
  return null;
}

// ------------------------------------------------------------------ definitions

/**
 * A deliberately SMALL table of stable technical definitions.
 *
 * The spec is explicit: do not build a huge static database to optimize a few
 * questions. When a definition is not confidently known we return null and the
 * router uses NORMAL_AI, which is always safe.
 */
const DEFINITIONS: Record<string, string> = {
  ram: 'RAM (Random Access Memory) is the temporary working memory your computer uses to hold programs and data while they are running. It is fast, but everything in it is lost when the power goes off.',
  cpu: 'The CPU (Central Processing Unit) is the chip that executes your computer\'s instructions - it is the part that actually does the calculating and decision-making.',
  'central processing unit': 'The CPU (Central Processing Unit) is the chip that executes your computer\'s instructions.',
  gpu: 'A GPU (Graphics Processing Unit) handles many simple operations in parallel, which makes it very good at graphics, video and AI workloads.',
  html: 'HTML (HyperText Markup Language) is the standard markup language that structures the content of a web page.',
  css: 'CSS (Cascading Style Sheets) is the language that controls how a web page looks: colours, layout, spacing and typography.',
  os: 'An operating system is the software that manages your computer\'s hardware and gives applications the services they need to run.',
  'operating system': 'An operating system is the software that manages your computer\'s hardware and gives applications the services they need to run.',
  api: 'An API (Application Programming Interface) is a defined way for one program to ask another program to do something.',
  ssd: 'An SSD (Solid State Drive) stores data on flash memory instead of spinning platters, so it is much faster and more durable than a hard disk.',
  hdd: 'An HDD (Hard Disk Drive) stores data on spinning magnetic platters. It is cheaper per gigabyte but slower than an SSD.',
  dns: 'DNS (Domain Name System) translates human-readable website names such as example.com into IP addresses your computer can reach.',
  http: 'HTTP (HyperText Transfer Protocol) is the request-and-response protocol used to transfer web pages and data between a client and a server.',
  https: 'HTTPS is HTTP encrypted with TLS, so the data in transit cannot be read or altered by anyone between you and the server.',
  url: 'A URL (Uniform Resource Locator) is the address of something on the web or network, such as https://example.com/page.',
  ip: 'An IP address is a numeric label assigned to a device on a network so data can be routed to it.',
  gpu2: '',
  'local area network': 'A LAN is a private network that connects devices within a single building or location.',
  lan: 'A LAN (Local Area Network) is a private network connecting devices in one building or location.',
  wan: 'A WAN (Wide Area Network) spans large geographic distances, such as the public internet.',
  ssh: 'SSH (Secure Shell) is an encrypted protocol for remotely controlling a machine and running commands on it securely.',
  json: 'JSON (JavaScript Object Notation) is a lightweight text format for structured data, written as key-value pairs.',
  sql: 'SQL (Structured Query Language) is the language used to query and modify relational databases.',
  python: 'Python is a readable, general-purpose programming language widely used for automation, data work, AI and backends.',
  javascript: 'JavaScript is the programming language that runs in web browsers and on servers through runtimes such as Node.js.',
  'machine learning': 'Machine learning is the practice of building systems that improve at a task by learning patterns from data rather than being told every rule.',
  ai: 'AI (Artificial Intelligence) is the field of building systems that perform tasks normally requiring human intelligence, such as understanding language or images.',
  gpu3: '',
  vram: 'VRAM (Video Random Access Memory) is the memory physically on a graphics card, used for textures, rendering and AI inference.',
  nvram: 'NVRAM is non-volatile memory that keeps its contents when power is removed, used to store firmware settings.',
  dnssec: 'DNSSEC authenticates DNS records with cryptographic signatures to prevent spoofing.',
  firewall: 'A firewall filters network traffic against a set of rules, allowing what should pass and blocking what should not.',
  'operating systems': 'An operating system is the software that manages your computer\'s hardware and gives applications the services they need to run.',
  http2: 'HTTP/2 is a revised version of HTTP that multiplexes many requests over a single connection, reducing overhead.',
  cdn: 'A CDN (Content Delivery Network) is a network of servers that caches content close to users so pages load faster.',
  'machine learning model': 'A machine learning model is a program whose internal parameters were fitted from data so it can generalise to new inputs.',
  'large language model': 'A large language model is a neural network trained on a very large amount of text that predicts and generates language.',
  llm: 'An LLM (Large Language Model) is a neural network trained on a very large amount of text so it can generate and understand language.',
  'neural network': 'A neural network is a layered set of simple mathematical functions trained on data to recognise patterns.',
  'web server': 'A web server is software that responds to HTTP requests, usually by returning web pages or data.',
  'web development': 'Web development is the work of building and maintaining websites and web applications.',
  'web design': 'Web design is the practice of planning and building the look, feel and usability of a website.',
  'web3': 'Web3 refers to decentralised applications built on blockchains and distributed networks.',
  'web3 development': 'Web3 development is building decentralised applications on blockchain networks.',
  'web3 security': 'Web3 security protects smart contracts, wallets and decentralised applications from exploits and attacks.',
  'web3.0': 'Web3 (also called Web 3.0) refers to decentralised applications built on blockchains and distributed networks.',
  'web3.0 security': 'Web3 security protects smart contracts, wallets and decentralised applications from exploits and attacks.',
};

/** Returns a confident local definition, or null to fall through to the AI. */
export function tryHandleDefinition(input: string): FastResult | null {
  const text = input.trim().toLowerCase().replace(/[?.!,]+$/g, '');
  const direct = DEFINITIONS[text];
  if (direct) return ok('DEFINITION', direct, text);

  const m = text.match(
    /^(?:what\s+(?:is|are|does)\s+(?:an?\s+)?|define\s+|meaning\s+of\s+|what does\s+)([a-z0-9 .+#-]{2,48})$/
  );
  if (!m) return null;
  const subject = m[1].trim();
  const answer = DEFINITIONS[subject] ?? DEFINITIONS[subject.replace(/s$/, '')];
  if (!answer) return null;
  return ok('DEFINITION', answer, subject);
}
