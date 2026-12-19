// Names for the core types the commands and their renderers use, over @foliwake/core-contract: each is a
// procedure's input or output, or a long operation's stored result (lib/result-types.ts).
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

export type { CoreCaller } from '@foliwake/core-contract';
export type {
  BranchResultCore,
  OperationResult,
  ResetStorageResult,
  SiteCreateResult,
  SyncResultCore,
} from './lib/result-types.js';

export type Grant = CoreOutput<'whoami'>;
export type Operation = CoreOutput<'operations.get'>;
export type Recovery = CoreOutput<'operations.recover'>;
export type SiteStatus = CoreOutput<'sites.status'>;
export type SiteList = CoreOutput<'sites.list'>;
export type ResetStoragePlan = CoreOutput<'sites.resetStoragePlan'>;
export type SourceList = CoreOutput<'sources.list'>;
export type PluginList = CoreOutput<'sources.plugins'>;
export type PendingAnswer = CoreOutput<'sources.pending'>;
export type ProbeAnswer = CoreOutput<'sources.probe'>;
export type AddAnswer = CoreOutput<'sources.add'>;
export type BranchList = CoreOutput<'branches.list'>;
export type BranchHistory = CoreOutput<'branches.history'>;
export type Changes = CoreOutput<'content.changes'>;
export type ChannelChanges = CoreOutput<'channels.changes'>;
export type RollbackPlan = CoreOutput<'channels.rollbackChanges'>;
export type SiteAccess = CoreOutput<'sites.access'>;
export type Validation = CoreOutput<'content.validate'>;
export type CredentialList = CoreOutput<'credentials.list'>;
export type CredentialSetResult = CoreOutput<'credentials.set'>;
export type CredentialRemoveResult = CoreOutput<'credentials.remove'>;
export type StorageSummary = CoreOutput<'sites.storageSummary'>;
export type StorageCheck = CoreOutput<'sites.checkStorage'>;
export type StorageTargetCheck = CoreOutput<'sites.checkStorageTarget'>;
export type StorageTarget = CoreInput<'sites.moveStorage'>['target'];
export type MoveStoragePlan = CoreOutput<'sites.moveStoragePlan'>;
export type StorageMoveAnswer = CoreOutput<'sites.storageMove'>;
export type MoveView = CoreOutput<'sites.stopStorageMove'>;
export type MoveStorageResult = NonNullable<CoreOutput<'sites.moveStorage'>['result']>;
export type CancelMoveResult = NonNullable<CoreOutput<'sites.cancelStorageMove'>['result']>;
export type RemoveOldStoragePlan = CoreOutput<'sites.removePreviousStoragePlan'>;
export type RemoveOldStorageResult = NonNullable<CoreOutput<'sites.removePreviousStorage'>['result']>;
