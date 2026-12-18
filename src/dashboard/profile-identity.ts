import { ConversationInputError } from "../conversations/conversation-records.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { saveAgentProfile, type LoadedAgentConfig } from "../local-config.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";

const presets = new Set(["penguin", "initials", "ink", "sage", "rose", "violet"]);
const chief = "chief-of-staff";

export function profileIdentity(config: LoadedAgentConfig) {
  return { name: config.name, avatar: config.avatar ?? config.chiefProfile?.avatar ?? "penguin" };
}

function avatar(value: unknown): string {
  if (typeof value !== "string" || value.length > 150_000) throw new ConversationInputError("Choose a smaller avatar.");
  if (presets.has(value)) return value;
  const plain = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!plain?.[1]) throw new ConversationInputError("Choose a PNG avatar.");
  const buffer = Buffer.from(plain[1], "base64");
  if (buffer.length < 57 || buffer.toString("base64") !== plain[1] ||
      !buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      buffer.readUInt32BE(8) !== 13 || buffer.toString("latin1", 12, 16) !== "IHDR" ||
      buffer.readUInt32BE(16) < 1 || buffer.readUInt32BE(16) > 256 ||
      buffer.readUInt32BE(20) < 1 || buffer.readUInt32BE(20) > 256 ||
      !buffer.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) {
    throw new ConversationInputError("Choose a resized PNG avatar.");
  }
  return value;
}

function text(value: unknown, max: number, label: string, optional = false): string {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) throw new ConversationInputError(`Enter ${label} up to ${max} characters.`);
  return value.trim();
}

function profileFields(input: unknown): asserts input is Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ConversationInputError("Enter a name and choose an avatar.");
  }
}

async function save(id: string, input: Record<string, unknown>, details?: { description: string; preference: string }) {
  const name = text(input.name, 120, "a name");
  const image = avatar(input.avatar);
  if (!agentIds().includes(id)) throw new ConversationInputError("This agent is unavailable.");
  const directory = agentDirectory(id);
  const saved = await withWorkerLock(directory, async () => {
    const config = readAgentSnapshot(id, (_db, current) => current);
    const { description, preference } = details ?? config.chiefProfile ?? { description: "", preference: "" };
    saveAgentProfile(directory, id === chief
      ? { name, chiefProfile: { avatar: image, description, preference } }
      : { name, avatar: image });
    return { name, avatar: image, description, preference };
  });
  if (!saved) throw new ConversationInputError("Your team is working. Try saving the profile when the current job finishes.");
  return saved;
}

export async function saveProfileIdentity(id: string, input: unknown) {
  profileFields(input);
  const { name, avatar } = await save(id, input);
  return { name, avatar };
}

export async function saveChiefProfile(input: unknown) {
  profileFields(input);
  return save(chief, input, {
    description: text(input.description ?? "", 240, "a description", true),
    preference: text(input.preference ?? "", 240, "a communication preference", true),
  });
}
