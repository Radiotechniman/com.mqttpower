'use strict';

const DEFAULT_TOPIC_PREFIX = 'homey_ha_energy/';

/**
 * Normalizes an MQTT topic prefix so it never starts with '/' and always ends with '/'.
 * Falls back to DEFAULT_TOPIC_PREFIX when empty or invalid.
 *
 * @param {string} [prefix]
 * @returns {string}
 */
function normalizeTopicPrefix(prefix) {
  if (typeof prefix !== 'string') {
    return DEFAULT_TOPIC_PREFIX;
  }

  const cleaned = prefix
    .trim()
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');

  if (!cleaned) {
    return DEFAULT_TOPIC_PREFIX;
  }

  return `${cleaned}/`;
}

/**
 * Builds the wildcard subscription topic for the configured prefix.
 *
 * @param {string} [prefix]
 * @returns {string}
 */
function buildSubscriptionTopic(prefix) {
  return `${normalizeTopicPrefix(prefix)}#`;
}

/**
 * Extracts <entity_slug> from `<prefix><entity_slug>/state`.
 * Returns null if the topic does not match the expected structure.
 *
 * @param {string} topic
 * @param {string} [prefix]
 * @returns {string|null}
 */
function extractEntitySlug(topic, prefix = DEFAULT_TOPIC_PREFIX) {
  if (typeof topic !== 'string') {
    return null;
  }

  const normalizedPrefix = normalizeTopicPrefix(prefix);
  if (!topic.startsWith(normalizedPrefix) || !topic.endsWith('/state')) {
    return null;
  }

  const slug = topic.slice(normalizedPrefix.length, -'/state'.length);
  if (!slug || slug.includes('/') || /\s/.test(slug)) {
    return null;
  }

  return slug;
}

/**
 * Parses a finite numeric value from a number or numeric string.
 * Rejects NaN, Infinity, booleans, objects, empty strings, and HA states like "unavailable".
 *
 * @param {*} value
 * @returns {number|null}
 */
function parseFiniteNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/**
 * Produces a readable fallback device name from a topic slug.
 *
 * @param {string} slug
 * @returns {string}
 */
function humanizeSlug(slug) {
  return String(slug)
    .replace(/[._-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Safely parses an incoming MQTT energy payload for a given topic.
 * Never throws on malformed JSON, unexpected types, or missing optional fields.
 *
 * @param {string} topic
 * @param {*} rawMessage
 * @param {string} [prefix]
 * @returns {{ok: boolean, ignored?: boolean, cleared?: boolean, slug?: string, reason?: string, warnings?: string[], entity?: object}}
 */
function parseEnergyMessage(topic, rawMessage, prefix = DEFAULT_TOPIC_PREFIX) {
  const slug = extractEntitySlug(topic, prefix);
  if (!slug) {
    return {
      ok: false,
      ignored: true,
      reason: `Topic "${topic}" does not match "${normalizeTopicPrefix(prefix)}<entity_slug>/state"`,
    };
  }

  let payloadObj = null;

  if (Buffer.isBuffer(rawMessage)) {
    rawMessage = rawMessage.toString('utf8');
  }

  if (typeof rawMessage === 'string') {
    const trimmed = rawMessage.trim();
    if (!trimmed) {
      return {
        ok: false,
        cleared: true,
        slug,
        reason: 'Empty payload (retained topic cleared)',
      };
    }

    try {
      payloadObj = JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        slug,
        reason: `Invalid JSON payload: ${err.message}`,
      };
    }
  } else if (rawMessage && typeof rawMessage === 'object' && !Array.isArray(rawMessage)) {
    payloadObj = rawMessage;
  } else {
    return {
      ok: false,
      slug,
      reason: 'Payload must be a JSON object or JSON string',
    };
  }

  if (!payloadObj || typeof payloadObj !== 'object' || Array.isArray(payloadObj)) {
    return {
      ok: false,
      slug,
      reason: 'Decoded JSON payload must be an object',
    };
  }

  const warnings = [];
  const rawKwh = parseFiniteNumber(payloadObj.kwh);
  if (rawKwh === null) {
    return {
      ok: false,
      slug,
      reason: 'Missing or non-numeric "kwh" value',
    };
  }

  let kwh = rawKwh;
  if (kwh < 0) {
    warnings.push(`Negative kwh (${rawKwh}) clamped to 0 for "${slug}"`);
    kwh = 0;
  }

  let watts = null;
  if (payloadObj.watts !== undefined && payloadObj.watts !== null && payloadObj.watts !== '') {
    const rawWatts = parseFiniteNumber(payloadObj.watts);
    if (rawWatts === null) {
      warnings.push(`Ignoring non-numeric watts value "${payloadObj.watts}" for "${slug}"`);
    } else if (rawWatts < 0) {
      warnings.push(`Negative watts (${rawWatts}) clamped to 0 for "${slug}"`);
      watts = 0;
    } else {
      watts = rawWatts;
    }
  }

  const id = (typeof payloadObj.id === 'string' && payloadObj.id.trim())
    ? payloadObj.id.trim()
    : slug;

  const name = (typeof payloadObj.name === 'string' && payloadObj.name.trim())
    ? payloadObj.name.trim()
    : ((typeof payloadObj.id === 'string' && payloadObj.id.trim()) ? payloadObj.id.trim() : humanizeSlug(slug));

  const area = (typeof payloadObj.area === 'string' && payloadObj.area.trim())
    ? payloadObj.area.trim()
    : null;

  const unit = (typeof payloadObj.unit === 'string' && payloadObj.unit.trim())
    ? payloadObj.unit.trim()
    : 'kWh';

  if (unit.toLowerCase() !== 'kwh') {
    warnings.push(`Unexpected unit "${unit}" for "${id}" (expected "kWh")`);
  }

  const updatedAt = (typeof payloadObj.updated_at === 'string' && payloadObj.updated_at.trim())
    ? payloadObj.updated_at.trim()
    : new Date().toISOString();

  return {
    ok: true,
    warnings,
    entity: {
      id,
      slug,
      topic,
      name,
      area,
      kwh: Math.round(kwh * 10000) / 10000,
      watts: watts === null ? null : Math.round(watts * 100) / 100,
      unit,
      updatedAt,
    },
  };
}

module.exports = {
  DEFAULT_TOPIC_PREFIX,
  normalizeTopicPrefix,
  buildSubscriptionTopic,
  extractEntitySlug,
  parseFiniteNumber,
  humanizeSlug,
  parseEnergyMessage,
};
