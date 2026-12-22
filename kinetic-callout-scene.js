const { gsap } = require("gsap");
const { MotionPathPlugin } = require("gsap/MotionPathPlugin");

gsap.registerPlugin(MotionPathPlugin);

const svgNamespace = "http://www.w3.org/2000/svg";
const routeDefinitions = [
  "M 72 56 C 190 22, 238 218, 418 102",
  "M 828 204 C 710 238, 662 42, 482 158"
];

function createSvgElement(tagName, attributes = {}) {
  const element = document.createElementNS(svgNamespace, tagName);
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, String(value));
  }
  return element;
}

function createKineticCalloutScene(container, text, { animate = true } = {}) {
  const lyricText = String(text || "");
  const words = lyricText.trim().split(/\s+/).filter(Boolean);
  const midpoint = Math.ceil(words.length / 2);
  const fragments = [
    words.slice(0, midpoint).join(" "),
    words.slice(midpoint).join(" ")
  ].filter(Boolean);
  const svg = createSvgElement("svg", {
    class: "kinetic-callout-svg",
    viewBox: "0 0 900 260",
    preserveAspectRatio: "xMidYMid meet",
    "aria-hidden": "true"
  });
  const routes = routeDefinitions.map((definition) => {
    const route = createSvgElement("path", {
      class: "kinetic-callout-route",
      d: definition,
      pathLength: 1
    });
    svg.append(route);
    return route;
  });
  const mainText = document.createElement("span");
  mainText.className = "kinetic-callout-main";
  mainText.textContent = lyricText;
  container.replaceChildren(svg, mainText);

  const animations = [];
  fragments.forEach((fragment, index) => {
    const group = createSvgElement("g", { class: "kinetic-callout-tag" });
    const lineDirection = index === 0 ? 1 : -1;
    const line = createSvgElement("line", {
      class: "kinetic-callout-leader",
      x1: 0,
      y1: 12,
      x2: lineDirection * 34,
      y2: 27
    });
    const dot = createSvgElement("circle", {
      class: "kinetic-callout-dot",
      cx: lineDirection * 34,
      cy: 27,
      r: 2.5
    });
    const label = createSvgElement("text", {
      class: "kinetic-callout-label",
      "text-anchor": "middle",
      "dominant-baseline": "central",
      "font-size": Math.max(14, Math.min(24, 260 / fragment.length))
    });
    label.textContent = fragment;
    group.append(line, dot, label);
    svg.append(group);

    animations.push(gsap.to(group, {
      duration: index === 0 ? 5.2 : 5.8,
      repeat: -1,
      yoyo: true,
      ease: "sine.inOut",
      paused: !animate,
      motionPath: {
        path: routes[index],
        align: routes[index],
        alignOrigin: [0.5, 0.5],
        autoRotate: false
      }
    }));
  });

  routes.forEach((route, index) => {
    animations.push(gsap.to(route, {
      strokeDashoffset: -1,
      duration: index === 0 ? 5.2 : 5.8,
      repeat: -1,
      ease: "none",
      paused: !animate
    }));
  });

  return {
    mainText,
    setPlaying(shouldPlay) {
      for (const animation of animations) {
        if (shouldPlay) animation.play();
        else animation.pause();
      }
    },
    kill() {
      for (const animation of animations) animation.kill();
    }
  };
}

module.exports = { createKineticCalloutScene };
