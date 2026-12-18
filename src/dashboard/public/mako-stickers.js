// The shared atlas has 25 individually centred, white-edged cutouts.
// Each tuple maps to a centre in the 1254 px PNG and a reaction.
(() => {
  const atlas = {
    money: [146,174,"flip"], blocks: [392,170,"hop"], sun: [627,166,"spin"],
    chat: [860,176,"pop"], folder: [1100,170,"tilt"],
    rocket: [149,408,"launch"], plug: [388,407,"zap"], wallet: [625,410,"flip"],
    gear: [860,408,"spin"], star: [1101,408,"twirl"],
    mail: [150,644,"launch"], clock: [389,643,"ring"], bulb: [620,640,"pop"],
    bag: [851,636,"swing"], heart: [1098,646,"beat"],
    work: [150,874,"hop"], search: [384,877,"peek"], shield: [621,877,"tilt"],
    bell: [848,876,"ring"], cloud: [1099,876,"float"],
    book: [148,1113,"tilt"], crown: [388,1110,"twirl"], camera: [626,1115,"zap"],
    sprout: [859,1113,"grow"], gift: [1101,1110,"hop"],
  };
  const poses = {
    hop: ["scale(1.2,.74)", "translateY(-34%) rotate(14deg) scale(1.23)", "scale(1.1,.9)"],
    pop: ["scale(.72)", "scale(1.42) rotate(-12deg)", "scale(.93)"],
    spin: ["rotate(-20deg)", "rotate(196deg) scale(1.3)", "rotate(350deg)"],
    twirl: ["rotate(-16deg)", "rotate(115deg) scale(1.3)", "rotate(-12deg)"],
    tilt: ["rotate(12deg)", "rotate(-24deg) scale(1.28)", "rotate(7deg)"],
    flip: ["scaleX(.6)", "scale(-1.28,1.28)", "scaleX(.75)"],
    launch: ["translate(-12%,12%)", "translate(32%,-36%) scale(1.25)", "translate(-5%,5%)"],
    zap: ["rotate(18deg)", "rotate(-20deg) scale(1.35)", "rotate(12deg)", "rotate(-5deg)"],
    swing: ["rotate(-23deg)", "rotate(27deg) scale(1.24)", "rotate(-15deg)", "rotate(6deg)"],
    ring: [24,-26,22,-20,14,-8].map(angle => 'rotate('+angle+'deg) scale(1.16)'),
    beat: ["scale(1.32)", "scale(1)", "scale(1.4)", "scale(1.06)"],
    peek: ["translate(-15%,6%)", "translate(10%,-13%) scale(1.45)", "translate(14%,4%)"],
    float: ["translate(-12%,-16%)", "translate(12%,-26%) scale(1.2)", "translate(6%,-12%)"],
    grow: ["scale(.7)", "scale(1.22,1.4) rotate(8deg)", "rotate(-10deg)"],
    grin: ["scale(1.1,.8)", "translateY(-26%) scale(1.35) rotate(-12deg)", "rotate(9deg) scale(1.2)", "rotate(-4deg)"],
  };
  const bot = `<svg viewBox="0 0 100 100" aria-hidden="true">
    <g stroke="white" stroke-width="6" stroke-linejoin="round">
      <path fill="#9a63ff" d="M10 32 16 9l23 15h23L86 9l4 23 6 30Q96 91 50 91T4 62Z"/>
      <rect x="7" y="23" width="86" height="62" rx="27" fill="#181818"/>
    </g>
    <g class="mako-calm" fill="#fff">
      <rect x="28" y="39" width="10" height="22" rx="5"/>
      <rect x="62" y="39" width="10" height="22" rx="5"/>
      <path d="M44 65q6 4 12 0" stroke="white" stroke-width="4" stroke-linecap="round" fill="none"/>
    </g>
    <g class="mako-grin">
      <path d="M23 47q8-16 16 0m22 0q8-16 16 0" stroke="white" stroke-width="6" stroke-linecap="round" fill="none"/>
      <path d="M30 54Q50 59 70 54C67 83 33 83 30 54" fill="white"/>
      <path d="M35 67q15-9 30 0Q50 85 35 67" fill="#ff6584"/>
      <path d="M20 57h4m52 0h4" stroke="#ff8a9e" stroke-width="7" stroke-linecap="round"/>
    </g>
  </svg>`;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  class Sticker extends HTMLElement {
    connectedCallback() {
      if (this.firstChild) return;
      const name = this.getAttribute("kind");
      const isBot = name === "bot";
      if (!isBot && !Object.hasOwn(atlas, name)) return;
      const art = document.createElement("span");
      art.className = "mako-cutout";
      let reaction = "grin";
      if (isBot) art.innerHTML = bot;
      else {
        const [x,y,motion] = atlas[name];
        reaction = motion;
        // Use a 224 px viewport so neighbouring stickers stay outside the crop.
        art.style.backgroundPosition = [(x-112)/1030*100+"%", (y-112)/1030*100+"%"].join(" ");
      }
      this.append(art);
      this.setAttribute("role","button");
      this.setAttribute("aria-label", isBot ? "Make the bot smile" : "Animate "+name+" sticker");
      this.tabIndex = 0;
      const heading = this.closest("h1,h2");
      if (heading && !heading.hasAttribute("aria-label")) heading.setAttribute("aria-label",heading.textContent.trim());
      const play = () => {
        clearTimeout(this.timer);
        this.classList.add("reacting");
        this.timer = setTimeout(() => this.classList.remove("reacting"), 900);
        this.motion?.cancel();
        if (reduced.matches) return;
        const end = reaction === "spin" ? "rotate(360deg)" : "none";
        this.motion = art.animate(["none",...poses[reaction],end].map(transform =>
          ({transform, easing:"cubic-bezier(.22,.68,.35,1)"})), {duration:reaction==="ring"?580:690});
      };
      this.onpointerenter = event => { if (event.pointerType === "mouse") play(); };
      this.onclick = play;
      this.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) play();
        }
      };
    }
    disconnectedCallback() {
      clearTimeout(this.timer);
      this.motion?.cancel();
      this.classList.remove("reacting");
    }
  }
  customElements.define("mako-sticker", Sticker);
  customElements.define("mako-collection", class extends HTMLElement {
    connectedCallback() {
      if (this.firstChild) return;
      for (const kind of ["bot", ...Object.keys(atlas)]) {
        const sticker = document.createElement("mako-sticker");
        sticker.setAttribute("kind", kind);
        this.append(sticker);
      }
    }
  });
})();
