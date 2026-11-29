'use strict';

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function createHierarchyError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Pure parent/child energy (kWh) and power (W) deduction engine.
 *
 * Each parent device subtracts the raw values of its direct children so that
 * the sum of all effective device values in Homey Energy equals the true total
 * without double counting (even in multi-level trees).
 */
class EnergyHierarchyEngine {
  constructor() {
    this._nodes = new Map();
  }

  /**
   * Registers or updates a device node in the hierarchy.
   *
   * @param {object} node
   * @param {string} node.id Canonical device ID (`data.id`)
   * @param {string} [node.name]
   * @param {'mqtt'|'dummy'} [node.type]
   * @param {string|null} [node.entityId]
   * @param {string|null} [node.parentId]
   * @param {number} [node.rawKwh]
   * @param {number|null} [node.rawWatts]
   * @param {boolean} [node.includePower]
   * @returns {string[]} Affected node IDs requiring recalculation
   */
  registerNode(node) {
    if (!node || typeof node.id !== 'string' || !node.id.trim()) {
      throw createHierarchyError('INVALID_NODE', 'Node must have a non-empty string id');
    }

    const id = node.id.trim();
    const existing = this._nodes.get(id);
    const oldParentId = existing ? existing.parentId : null;

    let parentId = node.parentId !== undefined
      ? (typeof node.parentId === 'string' && node.parentId.trim() ? node.parentId.trim() : null)
      : oldParentId;

    if (parentId === id) {
      parentId = null;
    }

    const rawKwh = typeof node.rawKwh === 'number' && Number.isFinite(node.rawKwh)
      ? Math.max(0, node.rawKwh)
      : (existing ? existing.rawKwh : 0);

    const rawWatts = node.rawWatts !== undefined
      ? (typeof node.rawWatts === 'number' && Number.isFinite(node.rawWatts) ? Math.max(0, node.rawWatts) : null)
      : (existing ? existing.rawWatts : null);

    const record = {
      id,
      name: node.name || (existing ? existing.name : id),
      type: node.type || (existing ? existing.type : 'mqtt'),
      entityId: node.entityId !== undefined ? node.entityId : (existing ? existing.entityId : null),
      parentId,
      rawKwh,
      rawWatts,
      includePower: node.includePower !== undefined ? Boolean(node.includePower) : (existing ? existing.includePower : true),
    };

    this._nodes.set(id, record);

    // Protect against externally loaded circular links
    if (record.parentId && this.wouldCreateCycle(id, record.parentId)) {
      record.parentId = null;
    }

    const affected = new Set([id]);
    if (oldParentId && this._nodes.has(oldParentId)) {
      affected.add(oldParentId);
    }
    if (record.parentId && this._nodes.has(record.parentId)) {
      affected.add(record.parentId);
    }

    return Array.from(affected);
  }

  /**
   * Unregisters a deleted device and detaches any children referencing it.
   *
   * @param {string} id
   * @returns {string[]} Affected remaining node IDs requiring recalculation
   */
  unregisterNode(id) {
    const existing = this._nodes.get(id);
    if (!existing) {
      return [];
    }

    const affected = new Set();
    if (existing.parentId && this._nodes.has(existing.parentId)) {
      affected.add(existing.parentId);
    }

    this._nodes.delete(id);

    for (const node of this._nodes.values()) {
      if (node.parentId === id) {
        node.parentId = null;
        affected.add(node.id);
      }
    }

    return Array.from(affected);
  }

  getNode(id) {
    const node = this._nodes.get(id);
    return node ? { ...node } : null;
  }

  hasNode(id) {
    return this._nodes.has(id);
  }

  getDirectChildren(parentId) {
    const children = [];
    for (const node of this._nodes.values()) {
      if (node.parentId === parentId) {
        children.push({ ...node });
      }
    }
    return children;
  }

  /**
   * Resolves a user-supplied parent reference (device id, HA entity_id, or exact device name)
   * to a canonical registered node ID.
   *
   * @param {string|null|undefined} reference
   * @returns {string|null|undefined} Canonical ID, `null` when clearing parent, `undefined` when not found
   */
  resolveParentReference(reference) {
    if (reference === null || reference === undefined) {
      return null;
    }
    const trimmed = String(reference).trim();
    if (!trimmed) {
      return null;
    }

    if (this._nodes.has(trimmed)) {
      return trimmed;
    }

    const lower = trimmed.toLowerCase();
    for (const node of this._nodes.values()) {
      if (node.id.toLowerCase() === lower) {
        return node.id;
      }
      if (node.entityId && node.entityId.toLowerCase() === lower) {
        return node.id;
      }
    }

    for (const node of this._nodes.values()) {
      if (node.name && node.name.trim().toLowerCase() === lower) {
        return node.id;
      }
    }

    return undefined;
  }

  /**
   * Checks whether setting `childId.parentId = proposedParentId` would introduce a cycle.
   *
   * @param {string} childId
   * @param {string|null} proposedParentId
   * @returns {boolean}
   */
  wouldCreateCycle(childId, proposedParentId) {
    if (!proposedParentId) {
      return false;
    }
    if (childId === proposedParentId) {
      return true;
    }

    const visited = new Set([childId]);
    let cursor = proposedParentId;

    while (cursor) {
      if (visited.has(cursor)) {
        return true;
      }
      visited.add(cursor);
      const node = this._nodes.get(cursor);
      if (!node) {
        break;
      }
      cursor = node.parentId;
    }

    return false;
  }

  /**
   * Validates and updates a child's parent relationship.
   *
   * @param {string} childId
   * @param {string|null|undefined} parentReference
   * @returns {{oldParentId: string|null, newParentId: string|null, affectedIds: string[]}}
   */
  setParent(childId, parentReference) {
    const child = this._nodes.get(childId);
    if (!child) {
      throw createHierarchyError('UNKNOWN_CHILD', `Device "${childId}" is not registered`);
    }

    const resolvedParentId = this.resolveParentReference(parentReference);
    if (resolvedParentId === undefined) {
      throw createHierarchyError(
        'UNKNOWN_PARENT',
        `Parent device "${parentReference}" not found`,
      );
    }

    if (resolvedParentId === childId) {
      throw createHierarchyError('SELF_PARENT', 'A device cannot be its own parent');
    }

    if (resolvedParentId && this.wouldCreateCycle(childId, resolvedParentId)) {
      throw createHierarchyError(
        'CIRCULAR_PARENT',
        `Circular parent/child link detected between "${childId}" and "${resolvedParentId}"`,
      );
    }

    const oldParentId = child.parentId;
    child.parentId = resolvedParentId;

    const affected = new Set([childId]);
    if (oldParentId && this._nodes.has(oldParentId)) {
      affected.add(oldParentId);
    }
    if (resolvedParentId && this._nodes.has(resolvedParentId)) {
      affected.add(resolvedParentId);
    }

    return {
      oldParentId,
      newParentId: resolvedParentId,
      affectedIds: Array.from(affected),
    };
  }

  /**
   * Updates raw kWh and/or W values for a node and returns all node IDs needing recalculation.
   *
   * @param {string} id
   * @param {{rawKwh?: number, rawWatts?: number|null, includePower?: boolean, name?: string}} values
   * @returns {string[]}
   */
  updateNodeValues(id, values = {}) {
    const node = this._nodes.get(id);
    if (!node) {
      throw createHierarchyError('UNKNOWN_NODE', `Device "${id}" is not registered`);
    }

    if (values.rawKwh !== undefined) {
      if (typeof values.rawKwh !== 'number' || !Number.isFinite(values.rawKwh)) {
        throw createHierarchyError('INVALID_VALUE', 'rawKwh must be a finite number');
      }
      node.rawKwh = Math.max(0, values.rawKwh);
    }

    if (values.rawWatts !== undefined) {
      if (values.rawWatts === null) {
        node.rawWatts = null;
      } else if (typeof values.rawWatts === 'number' && Number.isFinite(values.rawWatts)) {
        node.rawWatts = Math.max(0, values.rawWatts);
      } else {
        throw createHierarchyError('INVALID_VALUE', 'rawWatts must be a finite number or null');
      }
    }

    if (values.includePower !== undefined) {
      node.includePower = Boolean(values.includePower);
    }

    if (typeof values.name === 'string' && values.name.trim()) {
      node.name = values.name.trim();
    }

    const affected = new Set([id]);
    if (node.parentId && this._nodes.has(node.parentId)) {
      affected.add(node.parentId);
    }

    return Array.from(affected);
  }

  /**
   * Computes effective (net) energy and power for a single node after subtracting direct children.
   *
   * @param {string} id
   * @returns {object|null}
   */
  calculateEffective(id) {
    const node = this._nodes.get(id);
    if (!node) {
      return null;
    }

    const children = this.getDirectChildren(id);
    const warnings = [];

    const childrenKwhSum = roundTo(
      children.reduce((sum, child) => sum + (Number.isFinite(child.rawKwh) ? child.rawKwh : 0), 0),
      4,
    );

    const netKwhRaw = node.rawKwh - childrenKwhSum;
    const kwhClamped = netKwhRaw < 0;
    const effectiveKwh = kwhClamped ? 0 : roundTo(netKwhRaw, 4);

    if (kwhClamped) {
      const deficit = roundTo(Math.abs(netKwhRaw), 4);
      warnings.push(
        `Parent "${node.name}" (${node.id}) clamped to 0 kWh: children total (${childrenKwhSum} kWh) exceeds parent raw value (${node.rawKwh} kWh) by ${deficit} kWh`,
      );
    }

    let childrenWattsSum = 0;
    let effectiveWatts = null;
    let wattsClamped = false;

    if (node.rawWatts !== null && Number.isFinite(node.rawWatts)) {
      childrenWattsSum = roundTo(
        children.reduce((sum, child) => {
          if (child.includePower === false) {
            return sum;
          }
          if (typeof child.rawWatts === 'number' && Number.isFinite(child.rawWatts)) {
            return sum + child.rawWatts;
          }
          return sum;
        }, 0),
        2,
      );

      const netWattsRaw = node.rawWatts - childrenWattsSum;
      wattsClamped = netWattsRaw < 0;
      effectiveWatts = wattsClamped ? 0 : roundTo(netWattsRaw, 2);

      if (wattsClamped) {
        const deficitW = roundTo(Math.abs(netWattsRaw), 2);
        warnings.push(
          `Parent "${node.name}" (${node.id}) clamped to 0 W: children total (${childrenWattsSum} W) exceeds parent raw power (${node.rawWatts} W) by ${deficitW} W`,
        );
      }
    }

    return {
      id: node.id,
      name: node.name,
      type: node.type,
      entityId: node.entityId,
      parentId: node.parentId,
      childIds: children.map((c) => c.id),
      rawKwh: roundTo(node.rawKwh, 4),
      rawWatts: node.rawWatts === null ? null : roundTo(node.rawWatts, 2),
      childrenKwhSum,
      childrenWattsSum,
      effectiveKwh,
      effectiveWatts,
      kwhClamped,
      wattsClamped,
      warnings,
    };
  }

  /**
   * Computes effective values for all registered nodes.
   *
   * @returns {object[]}
   */
  getSnapshot() {
    return Array.from(this._nodes.keys())
      .map((id) => this.calculateEffective(id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

module.exports = {
  EnergyHierarchyEngine,
  roundTo,
};
