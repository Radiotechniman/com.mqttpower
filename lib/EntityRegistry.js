'use strict';

/**
 * Tracks discovered Home Assistant energy entities from MQTT,
 * deduplicated strictly by `entity_id`.
 */
class EntityRegistry {
  constructor() {
    this._entities = new Map();
  }

  /**
   * Inserts or updates an entity record keyed by `entity.id`.
   *
   * @param {object} entity Parsed entity from PayloadParser
   * @returns {{isNew: boolean, entity: object}}
   */
  upsert(entity) {
    if (!entity || typeof entity.id !== 'string' || !entity.id.trim()) {
      throw new Error('Entity must have a non-empty string id');
    }

    const id = entity.id.trim();
    const now = new Date().toISOString();
    const existing = this._entities.get(id);
    const isNew = !existing;

    const record = {
      id,
      slug: entity.slug || (existing ? existing.slug : id),
      topic: entity.topic || (existing ? existing.topic : ''),
      name: entity.name || (existing ? existing.name : id),
      area: entity.area !== undefined ? entity.area : (existing ? existing.area : null),
      kwh: entity.kwh,
      watts: entity.watts !== undefined ? entity.watts : null,
      unit: entity.unit || 'kWh',
      updatedAt: entity.updatedAt || now,
      firstSeenAt: existing ? existing.firstSeenAt : now,
      lastSeenAt: now,
    };

    this._entities.set(id, record);
    return { isNew, entity: { ...record } };
  }

  get(entityId) {
    const record = this._entities.get(entityId);
    return record ? { ...record } : null;
  }

  has(entityId) {
    return this._entities.has(entityId);
  }

  remove(entityId) {
    return this._entities.delete(entityId);
  }

  size() {
    return this._entities.size;
  }

  getAll() {
    return Array.from(this._entities.values())
      .map((item) => ({ ...item }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Returns discovered entities that are not yet paired as Homey devices.
   *
   * @param {Set<string>|string[]} pairedEntityIds
   * @returns {object[]}
   */
  getUnpaired(pairedEntityIds = []) {
    const pairedSet = pairedEntityIds instanceof Set ? pairedEntityIds : new Set(pairedEntityIds);
    return this.getAll().filter((entity) => !pairedSet.has(entity.id));
  }

  toJSON() {
    return this.getAll();
  }

  hydrate(records) {
    if (!Array.isArray(records)) {
      return;
    }
    for (const record of records) {
      if (record && typeof record.id === 'string' && record.id.trim()) {
        this._entities.set(record.id.trim(), {
          id: record.id.trim(),
          slug: record.slug || record.id.trim(),
          topic: record.topic || '',
          name: record.name || record.id.trim(),
          area: record.area !== undefined ? record.area : null,
          kwh: typeof record.kwh === 'number' && Number.isFinite(record.kwh) ? record.kwh : 0,
          watts: typeof record.watts === 'number' && Number.isFinite(record.watts) ? record.watts : null,
          unit: record.unit || 'kWh',
          updatedAt: record.updatedAt || null,
          firstSeenAt: record.firstSeenAt || new Date().toISOString(),
          lastSeenAt: record.lastSeenAt || new Date().toISOString(),
        });
      }
    }
  }
}

module.exports = { EntityRegistry };
