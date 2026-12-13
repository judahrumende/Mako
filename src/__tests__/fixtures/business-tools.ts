const schemas = {
  TAVILY_SEARCH: { query: "string", max_results: "integer", search_depth: "string", include_answer: "boolean", include_raw_content: "boolean", include_images: "boolean" },
  AGENT_MAIL_CREATE_INBOX: { months: "integer", client_id: "string", display_name: "string", username: "string" },
  AGENT_MAIL_EXTEND_INBOX: { inbox_id: "string", months: "integer" },
  AGENT_MAIL_LIST_POD_INBOXES: { limit: "integer", page_token: "string" },
  AGENT_MAIL_LIST_MESSAGES: { inbox_id: "string", limit: "integer", page_token: "string", labels: "array", ascending: "boolean", after: "string", before: "string" },
  AGENT_MAIL_GET_THREAD: { inbox_id: "string", thread_id: "string", limit: "integer" },
  AGENT_MAIL_GET_MESSAGE: { inbox_id: "string", message_id: "string" },
  AGENT_MAIL_SEND_MESSAGE: { inbox_id: "string", to: "array", subject: "string", text: "string", attachments: "array", headers: "object", labels: "array" },
  AGENT_MAIL_REPLY_TO_MESSAGE: { inbox_id: "string", message_id: "string", to: "string", text: "string", attachments: "array", headers: "object", labels: "array", reply_all: "boolean" },
};
const required: Record<string, string[]> = {
  TAVILY_SEARCH: ["query"], AGENT_MAIL_EXTEND_INBOX: ["inbox_id", "months"],
  AGENT_MAIL_LIST_MESSAGES: ["inbox_id"], AGENT_MAIL_GET_THREAD: ["inbox_id", "thread_id"],
  AGENT_MAIL_GET_MESSAGE: ["inbox_id", "message_id"], AGENT_MAIL_SEND_MESSAGE: ["inbox_id"],
  AGENT_MAIL_REPLY_TO_MESSAGE: ["inbox_id", "message_id"],
};

export const tools = Object.entries(schemas).map(([name, fields]) => ({
  name, inputSchema: { type: "object", properties: Object.fromEntries(Object.entries(fields).map(([field, type]) =>
    [field, type === "array" ? { type, items: { type: "string" } } : { type }])), required: required[name] ?? [] },
}));
