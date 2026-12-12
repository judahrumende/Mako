import { agentAvatar, button, el, get, primary } from "./workspace-ui.js";

const formats = ["image/png", "image/jpeg", "image/webp"];
const presets = ["initials", "ink", "sage", "rose", "violet"];

async function portrait(file) {
  if (!formats.includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG or WebP up to 5 MB.");
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("Couldn’t open this image. Choose a different file.");
  });
  try {
    const { width, height } = image;
    if (width * height > 16_000_000) throw new Error("Choose an image up to 16 megapixels.");
    const size = Math.min(width, height);
    const canvas = el("canvas");
    canvas.width = canvas.height = 144;
    canvas.getContext("2d").drawImage(image, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 144, 144);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}

export function editIdentity({ id, name, avatar = "initials" }, onSaved) {
  const dialog = el("dialog", "identity-editor");
  dialog.setAttribute("aria-label", "Edit profile");
  const field = el("input");
  field.required = true;
  field.maxLength = 120;
  field.value = name;
  field.autofocus = true;
  const preview = el("div", "identity-preview");
  const upload = el("input");
  upload.type = "file";
  upload.accept = formats.join(",");
  const error = el("div", "identity-error");
  error.id = "profile-save-error";
  field.setAttribute("aria-describedby", error.id);
  upload.setAttribute("aria-describedby", error.id);
  error.setAttribute("role", "alert");
  const save = el("button", primary, "Save profile");
  const cancel = button("Cancel", () => dialog.close());
  const choices = presets.map(preset => {
    const choice = button("", () => {
      avatar = preset;
      error.textContent = "";
      render();
    }, "identity-choice");
    choice.setAttribute("aria-label", `${preset[0].toUpperCase()}${preset.slice(1)} avatar`);
    return choice;
  });
  function render() {
    const agent = { id, name: field.value, avatar };
    preview.replaceChildren(agentAvatar(agent));
    choices.forEach((choice, index) => {
      choice.replaceChildren(agentAvatar(agent, presets[index]));
      choice.setAttribute("aria-pressed", String(avatar === presets[index]));
    });
  }
  const options = el("fieldset", "identity-options", el("legend", "", "Avatar"),
    el("div", "identity-presets", ...choices), el("label", "", "Upload avatar", upload));
  const form = el("form", "", el("h2", "", "Edit profile"), preview,
    el("label", "", "Name", field), options, error, el("div", "identity-actions", cancel, save));
  field.addEventListener("input", render);
  upload.addEventListener("change", async () => {
    const file = upload.files[0];
    if (!file) return;
    options.disabled = save.disabled = true;
    error.textContent = "";
    try {
      avatar = await portrait(file);
      render();
    } catch (failure) {
      error.textContent = failure.message;
    } finally {
      options.disabled = save.disabled = false;
      upload.value = "";
    }
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled) return;
    if (!field.value.trim()) {
      error.textContent = "Enter a name.";
      field.focus();
      return;
    }
    field.disabled = options.disabled = cancel.disabled = save.disabled = true;
    save.textContent = "Saving…";
    error.textContent = "";
    const endpoint = `/api/agents/${encodeURIComponent(id)}/profile`;
    const name = field.value.trim();
    let saved;
    try {
      saved = await get(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, avatar }),
      });
    } catch (failure) {
      if (!failure.status || failure.status >= 500 || failure.status === 200) {
        save.textContent = "Checking…";
        const checked = await get(endpoint).catch(() => null);
        if (checked?.name === name && checked.avatar === avatar) {
          dialog.close();
          onSaved({ name, avatar });
          return;
        }
        if (!checked) {
          cancel.disabled = false;
          save.textContent = "Save unconfirmed";
          error.textContent = "Couldn’t confirm the save. Close and refresh the profile before trying again.";
          cancel.focus();
          return;
        }
      }
      field.disabled = options.disabled = cancel.disabled = save.disabled = false;
      save.textContent = "Save profile";
      error.textContent = failure.message;
      save.focus();
      return;
    }
    dialog.close();
    onSaved(saved);
  });
  dialog.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
  dialog.addEventListener("close", () => dialog.remove());
  render();
  dialog.append(form);
  document.body.append(dialog);
  dialog.showModal();
}
