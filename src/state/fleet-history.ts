import type BetterSqlite3 from "better-sqlite3";
import type { ChildAutomaton, ChildStatus, RegistryEntry, ReputationEntry, ChildLifecycleState } from "../types.js";

type DatabaseType = BetterSqlite3.Database;

export interface ChildLifecycleEventRow {
  id: string; // ULID
  childId: string;
  fromState: string;
  toState: string;
  reason: string | null;
  metadata: string; // JSON
  createdAt: string;
}
export interface DiscoveredAgentCacheRow {
  agentAddress: string; // PRIMARY KEY
  agentCard: string; // JSON AgentCard
  fetchedFrom: string; // URI
  cardHash: string;
  validUntil: string | null;
  fetchCount: number;
  lastFetchedAt: string;
  createdAt: string;
}

export function fleetHistory(db: DatabaseType) {
  const getChildren = (): ChildAutomaton[] => {
    const rows = db
      .prepare("SELECT * FROM children ORDER BY created_at DESC")
      .all() as any[];
    return rows.map(deserializeChild);
  };

  const getChildById = (id: string): ChildAutomaton | undefined => {
    const row = db
      .prepare("SELECT * FROM children WHERE id = ?")
      .get(id) as any | undefined;
    return row ? deserializeChild(row) : undefined;
  };

  const insertChild = (child: ChildAutomaton): void => {
    db.prepare(
      `INSERT INTO children (id, name, address, sandbox_id, genesis_prompt, creator_message, funded_amount_cents, status, created_at, chain_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      child.id,
      child.name,
      child.address,
      child.sandboxId,
      child.genesisPrompt,
      child.creatorMessage ?? null,
      child.fundedAmountCents,
      child.status,
      child.createdAt,
      child.chainType ?? "evm",
    );
  };

  const updateStatus = (id: string, status: ChildStatus): void => updateChildStatus(db, id, status);


  const getRegistryEntry = (): RegistryEntry | undefined => {
    const row = db
      .prepare("SELECT * FROM registry LIMIT 1")
      .get() as any | undefined;
    return row ? deserializeRegistry(row) : undefined;
  };

  const setRegistryEntry = (entry: RegistryEntry): void => {
    db.prepare(
      `INSERT OR REPLACE INTO registry (agent_id, agent_uri, chain, contract_address, tx_hash, registered_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.agentId,
      entry.agentURI,
      entry.chain,
      entry.contractAddress,
      entry.txHash,
      entry.registeredAt,
    );
  };


  const insertReputation = (entry: ReputationEntry): void => {
    db.prepare(
      `INSERT INTO reputation (id, from_agent, to_agent, score, comment, tx_hash)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.id,
      entry.fromAgent,
      entry.toAgent,
      entry.score,
      entry.comment,
      entry.txHash ?? null,
    );
  };

  const getReputation = (agentAddress?: string): ReputationEntry[] => {
    const query = agentAddress
      ? "SELECT * FROM reputation WHERE to_agent = ? ORDER BY created_at DESC"
      : "SELECT * FROM reputation ORDER BY created_at DESC";
    const params = agentAddress ? [agentAddress] : [];
    const rows = db.prepare(query).all(...params) as any[];
    return rows.map(deserializeReputation);
  };

  return {
    getChildren,
    getChildById,
    insertChild,
    updateChildStatus: updateStatus,
    getRegistryEntry,
    setRegistryEntry,
    insertReputation,
    getReputation,
  };
}

function deserializeChild(row: any): ChildAutomaton {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    sandboxId: row.sandbox_id,
    genesisPrompt: row.genesis_prompt,
    creatorMessage: row.creator_message ?? undefined,
    fundedAmountCents: row.funded_amount_cents,
    status: row.status,
    createdAt: row.created_at,
    lastChecked: row.last_checked ?? undefined,
    chainType: row.chain_type ?? undefined,
  };
}

function deserializeRegistry(row: any): RegistryEntry {
  return {
    agentId: row.agent_id,
    agentURI: row.agent_uri,
    chain: row.chain,
    contractAddress: row.contract_address,
    txHash: row.tx_hash,
    registeredAt: row.registered_at,
  };
}

function deserializeReputation(row: any): ReputationEntry {
  return {
    id: row.id,
    fromAgent: row.from_agent,
    toAgent: row.to_agent,
    score: row.score,
    comment: row.comment,
    txHash: row.tx_hash ?? undefined,
    timestamp: row.created_at,
  };
}

export function lifecycleInsertEvent(db: DatabaseType, row: ChildLifecycleEventRow): void {
  db.prepare(
    `INSERT INTO child_lifecycle_events (id, child_id, from_state, to_state, reason, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.childId,
    row.fromState,
    row.toState,
    row.reason,
    row.metadata,
    row.createdAt,
  );
}

export function lifecycleGetEvents(db: DatabaseType, childId: string): ChildLifecycleEventRow[] {
  const rows = db
    .prepare("SELECT * FROM child_lifecycle_events WHERE child_id = ? ORDER BY created_at ASC")
    .all(childId) as any[];
  return rows.map(deserializeLifecycleEventRow);
}

export function lifecycleGetLatestState(db: DatabaseType, childId: string): ChildLifecycleState | null {
  const row = db
    .prepare("SELECT to_state FROM child_lifecycle_events WHERE child_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(childId) as { to_state: string } | undefined;
  return (row?.to_state as ChildLifecycleState) ?? null;
}

export function getChildrenByStatus(db: DatabaseType, status: string): any[] {
  return db
    .prepare("SELECT * FROM children WHERE status = ?")
    .all(status) as any[];
}

export function updateChildStatus(db: DatabaseType, childId: string, status: string): void {
  db.prepare(
    "UPDATE children SET status = ?, last_checked = datetime('now') WHERE id = ?",
  ).run(status, childId);
}

export function deleteChild(db: DatabaseType, childId: string): void {
  db.prepare("DELETE FROM children WHERE id = ?").run(childId);
  db.prepare("DELETE FROM child_lifecycle_events WHERE child_id = ?").run(childId);
}

function deserializeLifecycleEventRow(row: any): ChildLifecycleEventRow {
  return {
    id: row.id,
    childId: row.child_id,
    fromState: row.from_state,
    toState: row.to_state,
    reason: row.reason ?? null,
    metadata: row.metadata ?? "{}",
    createdAt: row.created_at,
  };
}


export function agentCacheUpsert(db: DatabaseType, row: DiscoveredAgentCacheRow): void {
  db.prepare(
    `INSERT INTO discovered_agents_cache
     (agent_address, agent_card, fetched_from, card_hash, valid_until, fetch_count, last_fetched_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_address) DO UPDATE SET
       agent_card = excluded.agent_card,
       fetched_from = excluded.fetched_from,
       card_hash = excluded.card_hash,
       valid_until = excluded.valid_until,
       fetch_count = fetch_count + 1,
       last_fetched_at = excluded.last_fetched_at`,
  ).run(
    row.agentAddress,
    row.agentCard,
    row.fetchedFrom,
    row.cardHash,
    row.validUntil,
    row.fetchCount,
    row.lastFetchedAt,
    row.createdAt,
  );
}

export function agentCacheGet(db: DatabaseType, agentAddress: string): DiscoveredAgentCacheRow | undefined {
  const row = db
    .prepare("SELECT * FROM discovered_agents_cache WHERE agent_address = ?")
    .get(agentAddress) as any | undefined;
  return row ? deserializeAgentCacheRow(row) : undefined;
}

export function agentCacheGetValid(db: DatabaseType): DiscoveredAgentCacheRow[] {
  const rows = db
    .prepare("SELECT * FROM discovered_agents_cache WHERE valid_until IS NULL OR valid_until >= datetime('now')")
    .all() as any[];
  return rows.map(deserializeAgentCacheRow);
}

export function agentCachePrune(db: DatabaseType): number {
  const result = db
    .prepare("DELETE FROM discovered_agents_cache WHERE valid_until IS NOT NULL AND valid_until < datetime('now')")
    .run();
  return result.changes;
}

function deserializeAgentCacheRow(row: any): DiscoveredAgentCacheRow {
  return {
    agentAddress: row.agent_address,
    agentCard: row.agent_card,
    fetchedFrom: row.fetched_from,
    cardHash: row.card_hash,
    validUntil: row.valid_until ?? null,
    fetchCount: row.fetch_count,
    lastFetchedAt: row.last_fetched_at,
    createdAt: row.created_at,
  };
}
