export const agentIdPattern = "[a-z][a-z0-9-]{0,31}";
export const jobIdPattern = "[a-zA-Z0-9-]{1,128}";
export const agentPagePattern = new RegExp(`^/agents/(${agentIdPattern})$`);
export const jobPagePattern = new RegExp(`^/jobs/(${agentIdPattern})/(${jobIdPattern})$`);
export const proposalPagePattern = new RegExp(`^/inbox/worker-proposals/(${jobIdPattern})$`);
const chiefChatId = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
export const chiefChatReturnPattern = new RegExp(`^(?:/chief(?:\\?(?:chat=${chiefChatId}(?:&auto=1)?|new=1))?|/agents\\?bot=chief-of-staff(?:&(?:chat=${chiefChatId}(?:&auto=1)?|new=1))?)$`);
