const { gsap } = require("gsap");
const { Flip } = require("gsap/Flip");

gsap.registerPlugin(Flip);

function getWordKey(word) {
  return word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function createWord(word) {
  const element = document.createElement("span");
  element.className = "lyric-continuity-word";
  element.textContent = word;
  return element;
}

function createLine(text, computedStyle) {
  const element = document.createElement("div");
  element.className = "lyric-continuity-line";
  for (const property of [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "fontStyle",
    "lineHeight",
    "letterSpacing",
    "textTransform",
    "textAlign",
    "color",
    "textShadow",
    "WebkitTextStroke"
  ]) {
    element.style[property] = computedStyle[property];
  }
  const words = (text.match(/\S+/g) || []).map((word) => createWord(word));
  element.append(...words);
  return { element, words };
}

function createLyricContinuity({ stage, lyric, historyElement, getText }) {
  let history = [];
  let activeTimeline = null;
  let activeLayer = null;
  let savedVisibility = "";
  let transitionCount = 0;

  function clearTransition() {
    if (activeTimeline) {
      activeTimeline.kill();
      activeTimeline = null;
    }
    if (activeLayer) {
      activeLayer.remove();
      activeLayer = null;
    }
    lyric.style.visibility = savedVisibility;
  }

  function renderHistory() {
    historyElement.replaceChildren();
    history.forEach((text, index) => {
      const line = document.createElement("div");
      line.className = "lyric-history-line";
      line.textContent = text;
      line.style.transform = `translate(-50%, -50%) translateY(-${(index + 1) * 34}px) translateZ(-${(index + 1) * 44}px) scale(${1 - (index + 1) * 0.08})`;
      line.style.opacity = String(Math.max(0.08, 0.24 - index * 0.065));
      line.style.filter = `blur(${0.4 + index * 0.65}px)`;
      historyElement.append(line);
    });
  }

  function transition(nextText, update, enabled = true) {
    clearTransition();
    const previousText = String(getText() || "").trim();
    const next = String(nextText || "").trim();
    const oldStyle = getComputedStyle(lyric);
    const oldLine = previousText ? createLine(previousText, oldStyle) : null;

    if (previousText && previousText !== next) {
      history = [previousText, ...history.filter((text) => text !== previousText)].slice(0, 3);
      renderHistory();
    }

    update();
    const currentText = String(getText() || next).trim();
    if (!enabled || !oldLine || !currentText || previousText === currentText) return;

    const newLine = createLine(currentText, getComputedStyle(lyric));
    const layer = document.createElement("div");
    layer.className = "lyric-transition-layer";
    layer.setAttribute("aria-hidden", "true");
    const outgoingHost = document.createElement("div");
    outgoingHost.className = "lyric-transition-copy";
    const incomingHost = document.createElement("div");
    incomingHost.className = "lyric-transition-copy";
    outgoingHost.append(oldLine.element);
    incomingHost.append(newLine.element);
    layer.append(outgoingHost, incomingHost);
    stage.append(layer);

    const oldWordsByKey = new Map();
    oldLine.words.forEach((word) => {
      const key = getWordKey(word.textContent || "");
      if (!key) return;
      const matches = oldWordsByKey.get(key) || [];
      matches.push(word);
      oldWordsByKey.set(key, matches);
    });

    const retainedWords = [];
    const availableOldWords = new Map(
      [...oldWordsByKey].map(([key, words]) => [key, [...words]])
    );
    const incomingWords = [];
    const retainedReplacements = [];
    for (const word of newLine.words) {
      const key = getWordKey(word.textContent || "");
      const match = key ? availableOldWords.get(key)?.shift() : null;
      if (match) {
        retainedWords.push(match);
        retainedReplacements.push([word, match]);
      } else {
        incomingWords.push(word);
      }
    }
    const retainedWordSet = new Set(retainedWords);
    const outgoingWords = oldLine.words.filter((word) => !retainedWordSet.has(word));

    const sharedState = retainedWords.length ? Flip.getState(retainedWords) : null;
    for (const [placeholder, retainedWord] of retainedReplacements) {
      retainedWord.textContent = placeholder.textContent;
      placeholder.replaceWith(retainedWord);
    }

    savedVisibility = lyric.style.visibility;
    lyric.style.visibility = "hidden";
    activeLayer = layer;
    const direction = transitionCount++ % 2 === 0 ? -1 : 1;
    activeTimeline = gsap.timeline({
      onComplete() {
        clearTransition();
      }
    });

    if (sharedState) {
      activeTimeline.add(Flip.from(sharedState, {
        duration: 0.56,
        ease: "power3.inOut",
        absolute: true
      }), 0.03);
    }
    if (outgoingWords.length) {
      activeTimeline.to(outgoingWords, {
        x: direction * 128,
        y: -16,
        rotationY: direction * 24,
        opacity: 0,
        duration: 0.42,
        stagger: 0.012,
        ease: "power3.in"
      }, 0);
    }
    if (incomingWords.length) {
      activeTimeline.fromTo(incomingWords, {
        x: -direction * 52,
        y: 17,
        rotationY: -direction * 10,
        scale: 0.92,
        opacity: 0
      }, {
        x: 0,
        y: 0,
        rotationY: 0,
        scale: 1,
        opacity: 1,
        duration: 0.48,
        stagger: 0.035,
        ease: "back.out(1.35)"
      }, 0.08);
    }
  }

  return {
    transition,
    dispose() {
      clearTransition();
      history = [];
      renderHistory();
    }
  };
}

module.exports = { createLyricContinuity };
