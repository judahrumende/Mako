(() => {
  const q = (s, p = document) => p.querySelector(s),
    all = (s, p = document) => Array.from(p.querySelectorAll(s)),
    reduce = matchMedia("(prefers-reduced-motion: reduce)");

  function mountPreviews() {
    const theme =
      document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const next = theme === "dark" ? "light" : "dark";
    all("[data-theme-toggle]").forEach((button) => {
      button.textContent = button.classList.contains("theme-switch")
        ? theme === "dark"
          ? "☼"
          : "☾"
        : next[0].toUpperCase() + next.slice(1) + " theme";
      button.onclick = () => {
        if (window.archipelagoTheme.setPreference(next)) return;
        document.documentElement.dataset.theme = next;
        const url = new URL(location.href);
        url.searchParams.delete("theme");
        history.replaceState(null, "", url);
        if (document.documentElement.dataset.theme !== theme) mountPreviews();
      };
    });
    all(".screen").forEach((screen, i) => {
      const view = q(
        "#preview-" + theme + "-" + screen.dataset.view,
      ).content.cloneNode(true);
      for (const node of all("[id]", view)) {
        const old = node.id;
        node.id = "preview-" + i + "-" + old;
        for (const ref of all("[fill],[stroke],[clip-path]", view))
          for (const attr of ["fill", "stroke", "clip-path"])
            if (ref.getAttribute(attr) === "url(#" + old + ")")
              ref.setAttribute(attr, "url(#" + node.id + ")");
      }
      q(".scale", screen).replaceChildren(view);
    });
  }
  mountPreviews();
  document.addEventListener("workspace:theme", mountPreviews);
  const size = () =>
    all(".screen").forEach((el) => {
      if (el.clientWidth)
        q(".scale", el).style.transform =
          "scale(" +
          el.clientWidth / (el.classList.contains("mobile") ? 390 : 1440) +
          ")";
    });
  size();
  window.addEventListener("resize", size);
  let paused = reduce.matches;
  function motion() {
    all(".waves i,.cursor,.source,.blink").forEach(
      (e) => (e.style.animationPlayState = paused ? "paused" : "running"),
    );
    q("[data-pause]").textContent = paused ? "Resume motion" : "Pause motion";
  }
  motion();
  q("[data-pause]").onclick = () => {
    paused = !paused;
    motion();
  };
  const sections = all(
    ".head,.split,.intro,.features .card,.window,.cards>button,.final .headline,.device",
  );
  let io = new IntersectionObserver(
    (entries) =>
      entries.forEach(({ target, isIntersecting }) => {
        if (isIntersecting) {
          if (!paused) target.classList.add("reveal");
          io.unobserve(target);
        }
      }),
    { threshold: 0.04 },
  );
  sections.forEach((el) => io.observe(el));
  let logs = [
    "Connect your AI accounts.\n\n› ChatGPT for conversation\n› API access for approved jobs",
    "Choose your starting funds.\n\n› AUD 20.00 example\n› AUD 10.00 reserve",
    "Decide which tools to enable.\n\n› Research only\n› Outreach requires approval",
    "Review the settings.\n\n› Chief of Staff ready\n› No live accounts connected",
  ];
  let steps = ["Connect", "Invest", "Enable", "Launch"],
    stage = 0;
  function show(box, n) {
    let screens = all(".screen", box),
      to = screens.find((s) => s.dataset.view === n);
    if (!to) return false;
    screens.forEach((s) => {
      if (s.parentElement === to.parentElement)
        s.classList.toggle("hide", s !== to);
    });
    all("[data-tab]", box).forEach((b) =>
      b.setAttribute("aria-pressed", b.dataset.tab === n),
    );
    size();
    if (!paused)
      to.animate(
        [
          { opacity: 0.28, translate: "0 6px" },
          { opacity: 1, translate: "0" },
        ],
        { duration: 320, easing: "ease-out" },
      );
    if (box.id === "connect") {
      stage = steps.indexOf(n);
      q("[data-log]").textContent =
        "mako / " + n.toLowerCase() + "\n\n" + logs[stage];
      q("[data-next]").textContent = stage === 3 ? "Restart ↺" : "Next step →";
    }
    if (box.id === "motion") {
      q("[data-chart]").hidden = n === "Pay";
      q("[data-ledger]").textContent =
        n === "Pay"
          ? "Budget card\n\nManual funding\nSample only"
          : "18 Dec\n\nReceipts\nAUD 1,250.99\n\nPurchases\nAUD 0.00";
    }
    if (box.id === "report") {
      let v = {
        Files: [
          "April and May price lists",
          "Use the sample files to compare prices by product code.",
        ],
        Review: [
          "Three differences",
          "One price changed. One item was added and one disappeared.",
        ],
        Jobs: [
          "Job history",
          "Find completed work and check which jobs need your attention.",
        ],
      }[n];
      q("[data-result]").textContent = v[0];
      q("[data-report]").textContent = v[1];
    }
    return true;
  }
  show(q("#connect"), "Connect");
  q("[data-next]").onclick = () => show(q("#connect"), steps[(stage + 1) % 4]);
  all("[data-tab]").forEach(
    (b) => (b.onclick = () => show(b.closest("section"), b.dataset.tab)),
  );
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const trigger = ev.target.closest('.mkview div[role="button"][data-open]');
    if (trigger) {
      ev.preventDefault();
      trigger.click();
    }
  });
  document.addEventListener("click", (ev) => {
    const e = ev.target.closest(".mkview [data-open]");
    if (!e) return;
    ev.preventDefault();
    ev.stopPropagation();
    let dest = e.dataset.open;
    if (!show(e.closest("section,header"), dest))
      location.assign(e.dataset.href);
  });
  q("[data-chat]").onsubmit = (e) => {
    e.preventDefault();
    q("[data-reply]").textContent =
      "Sample reply · Two agents are idle. Open Jobs to review the latest work.";
    q("[data-chat] input").value = "";
    show(q("#product"), "Jobs");
  };
  for (let [k, v] of Object.entries({
    approve: "Approved in this demo. No email was sent.",
    revise: "Draft returned to Coral for changes.",
    reset: "Waiting for your decision",
  }))
    q("[data-" + k + "]").onclick = () => {
      q("[data-decision]").textContent = v;
      all("[data-approve],[data-revise]").forEach((b) => {
        b.disabled = k !== "reset";
        b.style.opacity = b.disabled ? 0.5 : 1;
      });
    };
  let chart = q("[data-chart]");
  chart.onpointermove = (e) => {
    let r = chart.getBoundingClientRect(),
      day = 12 + Math.round((6 * (e.clientX - r.left)) / r.width);
    q("[data-ledger]").textContent =
      day +
      " Dec\n\nReceipts\nAUD " +
      (day === 18 ? "1,250.99" : "0.00") +
      "\n\nPurchases\nAUD 0.00";
  };
  all("[data-source]").forEach(
    (e, i) =>
      (e.onclick = () =>
        (q("[data-tool]").textContent =
          e.textContent +
          " · " +
          [
            "Compare two supplier exports.",
            "Talk to your Chief of Staff.",
            "Run authorized jobs within a cap.",
            "Find public sources for a review.",
            "Draft a reply for approval.",
            "Attach context to a job.",
          ][i])),
  );
  all("[data-prompt]").forEach(
    (e) =>
      (e.onclick = async () => {
        try {
          await navigator.clipboard.writeText(e.dataset.prompt);
          q("[data-copy]").textContent = "Prompt copied.";
        } catch {
          q("[data-copy]").textContent = e.dataset.prompt;
        }
      }),
  );
  q("[data-menu]").onclick = () => q("#mobilemenu").classList.toggle("hide");
  all('a[href^="#"]').forEach(
    (a) =>
      (a.onclick = (e) => {
        e.preventDefault();
        q(a.getAttribute("href")).scrollIntoView({
          behavior: paused ? "instant" : "smooth",
        });
      }),
  );
  const motionArea = q("#motion .stage"),
    canvas = q("#orb"),
    ctx = canvas.getContext("2d"),
    glass = q("#lens"),
    orb = q("#orbit");
  let angle = 0.25,
    drag = false,
    last = 0,
    visible = false,
    raf = 0;
  function draw() {
    ctx.clearRect(0, 0, 920, 600);
    ctx.save();
    ctx.translate(625, 404);
    ctx.rotate(-0.23);
    function point(a, b) {
      let x = Math.cos(a) * Math.cos(b),
        y = Math.sin(a),
        z = Math.cos(a) * Math.sin(b);
      return [330 * x, 330 * (y * 0.94 - z * 0.34), z * 0.94 + y * 0.34];
    }
    for (let i = -8; i <= 8; i++) {
      ctx.beginPath();
      for (let j = 0; j <= 180; j++) {
        let [x, y, z] = point((i * Math.PI) / 18, (j * Math.PI) / 90 + angle);
        if (z > 0) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = "#ffffff28";
      ctx.stroke();
    }
    for (let i = 0; i < 36; i++) {
      ctx.beginPath();
      for (let j = -45; j <= 45; j++) {
        let [x, y, z] = point((j * Math.PI) / 90, (i * Math.PI) / 18 + angle);
        if (z > 0) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    for (let i = 0; i < 6800; i++) {
      let a = Math.asin((2 * i) / 6800 - 1),
        b = i * 2.39996,
        [x, y, z] = point(a, b + angle);
      if (z < 0) continue;
      let v =
        Math.sin(6 * a + Math.cos(b * 5)) +
        Math.cos(5 * b - a * 4) +
        0.6 * Math.sin(11 * b + 6 * a);
      ctx.fillStyle = v > 0.45 ? "#ffffffa0" : "#ffffff22";
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.restore();
  }
  function loop() {
    cancelAnimationFrame(raf);
    draw();
    if (visible && !paused && !orb.hidden) {
      if (!drag) angle += 0.0025;
      raf = requestAnimationFrame(loop);
    }
  }
  new IntersectionObserver((es) => {
    visible = es[0].isIntersecting;
    loop();
  }).observe(motionArea);
  canvas.onpointerdown = (e) => {
    drag = true;
    last = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (drag) {
      angle += (e.clientX - last) * 0.009;
      last = e.clientX;
      draw();
    }
  };
  canvas.onpointerup = canvas.onpointercancel = () => (drag = false);
  q("[data-pause]").addEventListener("click", loop);
  function mode(n) {
    orb.hidden = n !== "Globe";
    glass.hidden = n !== "Glass";
    q("[data-chart]").hidden = n !== "Finance";
    if (n === "Globe" || n === "Glass") {
      show(q("#motion"), n === "Glass" ? "Pay" : "Finance");
      q("[data-chart]").hidden = true;
      q("[data-ledger]").textContent =
        n === "Globe"
          ? "Team activity\n\nCoral · Chief\nAtlas · Worker\n\nDrag the globe to rotate."
          : "Budget card\n\nMove over the card to slide the glass lens.";
    }
    all("#motion [data-tab]").forEach((b) =>
      b.setAttribute("aria-pressed", b.dataset.tab === n),
    );
    loop();
  }
  all("#motion [data-tab]").forEach((b) =>
    b.addEventListener("click", () => mode(b.dataset.tab)),
  );
  motionArea.onpointermove = (e) => {
    if (!glass.hidden) {
      let r = glass.parentElement.getBoundingClientRect();
      glass.style.left =
        Math.max(0, Math.min(r.width, e.clientX - r.left)) + "px";
      glass.style.top =
        Math.max(0, Math.min(r.height, e.clientY - r.top)) + "px";
    }
  };
  mode("Globe");
  let reply = q("#reply"),
    phone = q("#mobile"),
    timer;
  function cycle() {
    clearInterval(timer);
    if (paused) return;
    let n = 0;
    timer = setInterval(() => {
      if (paused) return;
      reply.textContent = [
        "Checking the queue…",
        "Two agents are idle.",
        "Your review is ready.",
      ][n++ % 3];
      reply.animate(
        [
          { opacity: 0, translate: "0 8px" },
          { opacity: 1, translate: "0" },
        ],
        { duration: 350 },
      );
    }, 3000);
  }
  new IntersectionObserver((es) => {
    if (es[0].isIntersecting) cycle();
    else clearInterval(timer);
  }).observe(phone);
  q("[data-pause]").addEventListener("click", cycle);
  q("[data-phone]").onclick = () => {
    show(phone, "Fleet");
    reply.textContent = "Opening your team…";
    clearInterval(timer);
  };
  q("[data-dismiss]").onclick = () => {
    q("#notify").hidden = true;
    clearInterval(timer);
  };
  q("[data-ask]").onclick = () => {
    q("#notify").hidden = false;
    cycle();
  };
  let progress = q("#scrollprogress");
  addEventListener(
    "scroll",
    () => {
      progress.style.transform =
        "scaleX(" +
        scrollY / Math.max(1, document.body.scrollHeight - innerHeight) +
        ")";
    },
    { passive: true },
  );
})();
