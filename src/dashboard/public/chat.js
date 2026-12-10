function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();
}

const portraits = new Map([
  ["tidepool", "market-stall"],
  ["fieldnotes", "print-shop"],
  ["quietcurrent", "workshop"],
]);

function setAvatar(node, name, id) {
  node.textContent = initials(name);
  node.dataset.avatar = id;
  const portrait = portraits.get(id);
  if (portrait) {
    const image = document.createElement("img");
    image.src = `/art/${portrait}.webp`;
    image.alt = "";
    node.replaceChildren(image);
  }
}

function answer(agent, message, money) {
  if (/\b(budget|spent|spend|costs?|money|revenue|earn(?:ed|ings)?|profit|finances?)\b/i.test(message)) {
    const revenue = money(agent.earnedCents);
    const costs = money(agent.spentCents);
    const net = money(agent.earnedCents - agent.spentCents);
    const remaining = money(Math.max(0, agent.budgetCents - agent.spentCents));
    return `${revenue} revenue · ${costs} spent · ${net} net · ${remaining} budget left.`;
  }
  if (/\b(complete[ds]?|finished|landmarks?|accomplish(?:ments|ed)?)\b/i.test(message)) {
    const summary = `I have ${agent.completedTasks} completed tasks and ${agent.openTasks} open.`;
    const landmarks = agent.landmarks.map(({ label }) => label).join(", ");
    const landmarkSummary = landmarks ? `Island landmarks: ${landmarks}.` : "There are no landmarks yet.";
    return /\blandmarks?\b/i.test(message) ? landmarkSummary : summary;
  }
  if (/\b(next|plan|priority|work|project|status|progress)\b/i.test(message)) {
    return agent.nextStep;
  }
  return "In this demo I can answer questions about my current project, completed work, or finances. Try asking what I’m working on or how much budget is left.";
}

export function createChatView(getAgent, money) {
  const button = document.querySelector("#message-agent");
  const dialog = document.querySelector("#agent-chat");
  const log = document.querySelector("#chat-log");
  const form = document.querySelector("#chat-form");
  const input = document.querySelector("#chat-input");
  const send = form.querySelector(".chat-send");
  const close = dialog.querySelector(".chat-close");
  const attachmentInput = document.querySelector("#chat-file-input");
  const attach = document.querySelector("#chat-attach");
  const attachments = document.querySelector("#chat-files");
  const voice = document.querySelector("#chat-voice");
  const voiceStatus = document.querySelector("#chat-voice-status");
  const stopAudio = document.querySelector("#chat-stop-audio");
  const desktop = matchMedia("(min-width: 960px)");
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  const conversations = new Map();
  let activeConversation;
  let recognition;
  let utterance;

  function refreshComposer() {
    const files = activeConversation.files;
    attachments.hidden = files.length === 0;
    attachments.replaceChildren(...files.map((file, index) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = file.name;
      name.title = file.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      remove.addEventListener("click", () => {
        files.splice(index, 1);
        refreshComposer();
        attach.focus();
      });
      item.append(name, remove);
      return item;
    }));
    send.disabled = !input.value.trim() && files.length === 0;
  }

  function drawChat(agent) {
    const conversation = conversations.get(agent.id) ?? {
      messages: [{ from: "agent", text: `Hi, I’m ${agent.name}. Ask me about my project, budget, or completed work.` }],
      draft: "",
      files: [],
      voiceReply: false,
    };
    conversations.set(agent.id, conversation);
    if (activeConversation !== conversation) {
      stopVoice();
      activeConversation = conversation;
      input.value = conversation.draft;
      refreshComposer();
    }
    document.querySelector("#chat-agent-name").textContent = agent.name;
    setAvatar(document.querySelector("#chat-agent-avatar"), agent.name, agent.id);
    log.replaceChildren(...conversation.messages.map(({ from, text, files }) => {
      const line = document.createElement("div");
      line.className = `chat-line chat-${from}`;
      const avatar = document.createElement("span");
      avatar.className = "chat-avatar";
      avatar.setAttribute("aria-hidden", "true");
      const name = from === "agent" ? agent.name : "You";
      setAvatar(avatar, name, from === "agent" ? agent.id : "you");
      const bubble = document.createElement("div");
      bubble.className = "chat-bubble";
      const author = document.createElement("strong");
      author.textContent = name;
      const content = document.createElement("p");
      bubble.append(author);
      if (text) {
        content.textContent = text;
        bubble.append(content);
      }
      if (files?.length) {
        const list = document.createElement("ul");
        list.className = "chat-message-files";
        list.setAttribute("aria-label", "Attachments");
        for (const { name, url } of files) {
          const item = document.createElement("li");
          const link = document.createElement("a");
          link.href = url;
          link.download = name;
          link.textContent = name;
          item.append(link);
          list.append(item);
        }
        bubble.append(list);
      }
      line.append(avatar, bubble);
      return line;
    }));
    log.scrollTop = log.scrollHeight;
  }

  function stopSpeaking() {
    if (!utterance) return;
    utterance = undefined;
    stopAudio.hidden = true;
    window.speechSynthesis.cancel();
  }

  function stopVoice() {
    const previous = recognition;
    recognition = undefined;
    previous?.abort();
    stopSpeaking();
    voice.setAttribute("aria-pressed", "false");
    voiceStatus.textContent = "";
  }

  function speak(text) {
    if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) return;
    stopSpeaking();
    const reply = new SpeechSynthesisUtterance(text);
    utterance = reply;
    reply.onend = reply.onerror = () => {
      if (utterance !== reply) return;
      utterance = undefined;
      stopAudio.hidden = true;
    };
    stopAudio.hidden = false;
    window.speechSynthesis.speak(reply);
  }

  voice.addEventListener("click", () => {
    if (!Recognition) {
      voiceStatus.textContent = "Voice dictation is unavailable in this browser.";
      return;
    }
    if (recognition) {
      recognition.stop();
      return;
    }
    stopSpeaking();
    const session = new Recognition();
    recognition = session;
    const conversation = activeConversation;
    session.lang = navigator.language || "en-AU";
    voiceStatus.textContent = "Starting browser dictation…";
    voice.setAttribute("aria-pressed", "true");
    session.onstart = () => {
      if (recognition === session) voiceStatus.textContent = "Listening… Click the mic to stop.";
    };
    session.onresult = (event) => {
      if (recognition !== session || activeConversation !== conversation) return;
      const words = Array.from(event.results).slice(event.resultIndex)
        .filter((result) => result.isFinal).map((result) => result[0].transcript.trim()).join(" ");
      if (!words) return;
      input.value = [input.value.trimEnd(), words].filter(Boolean).join(" ").slice(0, input.maxLength);
      conversation.draft = input.value;
      conversation.voiceReply = true;
      send.disabled = false;
      voiceStatus.textContent = "Dictation added to your draft.";
    };
    session.onerror = (event) => {
      if (recognition !== session) return;
      voiceStatus.textContent = event.error === "not-allowed"
        ? "Allow microphone access in your browser to dictate."
        : "Dictation couldn’t hear you. Try again or type your message.";
    };
    session.onend = () => {
      if (recognition !== session) return;
      recognition = undefined;
      voice.setAttribute("aria-pressed", "false");
      if (voiceStatus.textContent.startsWith("Listening") || voiceStatus.textContent.startsWith("Starting")) {
        voiceStatus.textContent = "";
      }
    };
    try {
      session.start();
    } catch {
      recognition = undefined;
      voice.setAttribute("aria-pressed", "false");
      voiceStatus.textContent = "Couldn’t start browser dictation.";
    }
  });
  stopAudio.addEventListener("click", stopSpeaking);

  attach.addEventListener("click", () => attachmentInput.click());
  attachmentInput.addEventListener("change", () => {
    if (!activeConversation) return;
    activeConversation.files.push(...attachmentInput.files);
    attachmentInput.value = "";
    refreshComposer();
  });

  function sync() {
    const agent = getAgent();
    button.disabled = !agent;
    if (!agent) return;
    setAvatar(button.querySelector(".chat-avatar"), agent.name, agent.id);
    button.setAttribute("aria-label", dialog.open ? "Close chat" : `Message ${agent.name}`);
    if (dialog.open) drawChat(agent);
  }

  button.addEventListener("click", () => {
    if (dialog.open) {
      dialog.close();
      return;
    }
    const agent = getAgent();
    if (!agent) return;
    drawChat(agent);
    if (desktop.matches) dialog.show();
    else dialog.showModal();
    button.setAttribute("aria-expanded", "true");
    button.setAttribute("aria-label", "Close chat");
    button.querySelector(".message-agent-label").textContent = "Close chat";
    close.focus({ preventScroll: true });
    log.scrollTop = log.scrollHeight;
  });
  close.addEventListener("click", () => dialog.close());
  desktop.addEventListener("change", () => {
    if (!dialog.open) return;
    dialog.close();
    if (desktop.matches) dialog.show();
    else dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    stopVoice();
    button.setAttribute("aria-expanded", "false");
    button.querySelector(".message-agent-label").textContent = "Message me";
    sync();
    button.focus({ preventScroll: true });
  });
  dialog.addEventListener("keydown", (event) => {
    if (desktop.matches && event.key === "Escape" && !event.defaultPrevented) {
      dialog.close();
    }
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  input.addEventListener("input", () => {
    activeConversation.draft = input.value;
    send.disabled = !input.value.trim() && activeConversation.files.length === 0;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!send.disabled) form.requestSubmit();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const agent = getAgent();
    const text = input.value.trim();
    if (!agent || (!text && !activeConversation?.files.length)) return;
    const conversation = conversations.get(agent.id);
    const files = conversation.files.map((file) => ({ name: file.name, url: URL.createObjectURL(file) }));
    const note = files.length ? "Attachments stay here. This demo can’t read their contents." : "";
    const reply = [text ? answer(agent, text, money) : "", note].filter(Boolean).join("\n\n");
    conversation.messages.push({ from: "you", text, files }, { from: "agent", text: reply });
    const readReply = conversation.voiceReply;
    conversation.voiceReply = false;
    conversation.draft = "";
    conversation.files = [];
    input.value = "";
    stopVoice();
    refreshComposer();
    drawChat(agent);
    input.focus();
    if (readReply) speak(reply);
  });
  return { sync };
}
