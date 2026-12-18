import { agentMail } from "../integrations/agent-mail.js";

export const beginAgentRegistration = (agentId: string, origin: string) => agentMail().beginRegistration(agentId, origin);
export const claimAgentConfirmationResend = (agentId: string, origin: string) => agentMail().claimResend(agentId, origin);
export const fillAgentCredential = (agentId: string, origin: string, field: "email" | "password",
  fill: (value: string) => Promise<void>) => agentMail().fill(agentId, origin, field, fill);
export const useAgentConfirmation = (agentId: string, origin: string, use: (value: string) => Promise<void>) =>
  agentMail().useConfirmation(agentId, origin, use);
