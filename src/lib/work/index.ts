// vybd-work: contributors doing paid work for brands (vybd-work CONTRACT.md v1). Import from "@/lib/work" only.
export { FAKE_TEMPLATES, WorkError, clearTemplateCache, setWorkClient, templates, work, workMode, type FakeWork, type WorkClient } from "./client";
export { WEBHOOK_HEADERS, WebhookEvent, WebhookEventName, type Template } from "./contract";
export { signWork, verifyWork } from "./sign";
