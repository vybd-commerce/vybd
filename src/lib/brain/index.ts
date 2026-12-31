// vybd-brain: the business's memory (vybd-brain CONTRACT.md, memory layer v1). Import from "@/lib/brain" only.
export { brain, BrainError, setBrainClient, signBrain, type BrainClient } from "./client";
export { briefData, RECORD_TYPES, type MemoryScope, type MemorySource, type RecordEvent } from "./contract";
export { batches, syncBrain, syncScope, type SyncResult } from "./sync";
