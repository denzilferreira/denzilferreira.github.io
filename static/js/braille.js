/* Braille reading mode — Grade 1 (contractless) English Braille.
   Toggles journal entries and the CV between plain text and Unicode Braille
   patterns (U+2800–U+28FF), for refreshable Braille display users checking
   content, braille learners, and accessibility demos. */
(function () {
    "use strict";

    var LETTERS = {
        a: "⠁", b: "⠃", c: "⠉", d: "⠙", e: "⠑", f: "⠋", g: "⠛", h: "⠓",
        i: "⠊", j: "⠚", k: "⠅", l: "⠇", m: "⠍", n: "⠝", o: "⠕", p: "⠏",
        q: "⠟", r: "⠗", s: "⠎", t: "⠞", u: "⠥", v: "⠧", w: "⠺", x: "⠭",
        y: "⠽", z: "⠵"
    };
    var DIGITS = {
        "1": "⠁", "2": "⠃", "3": "⠉", "4": "⠙", "5": "⠑",
        "6": "⠋", "7": "⠛", "8": "⠓", "9": "⠊", "0": "⠚"
    };
    var PUNCT = {
        ".": "⠲", ",": "⠂", ";": "⠆", ":": "⠒", "?": "⠦", "!": "⠖",
        "'": "⠄", "-": "⠤", "/": "⠌", "(": "⠐", ")": "⠠", "[": "⠐",
        "]": "⠠", "“": "⠐⠶", "”": "⠐⠶", "‘": "⠐⠄", "’": "⠠⠄",
        "—": "⠤⠤", "–": "⠤", "…": "⠄⠄⠄", "·": "⠆", "×": "⠐⠦"
    };
    var CAP = "⠠";      // capital sign
    var NUM = "⠼";      // number sign

    function toBraille(text) {
        var out = "";
        var inNumber = false;
        for (var i = 0; i < text.length; i++) {
            var ch = text[i];
            var lower = ch.toLowerCase();
            var isDigit = DIGITS.hasOwnProperty(ch);
            if (isDigit) {
                if (!inNumber) { out += NUM; inNumber = true; }
                out += DIGITS[ch];
                continue;
            }
            inNumber = false;
            if (LETTERS.hasOwnProperty(lower)) {
                if (ch !== lower && ch === ch.toUpperCase()) out += CAP;
                out += LETTERS[lower];
                continue;
            }
            if (PUNCT.hasOwnProperty(ch)) { out += PUNCT[ch]; continue; }
            if (PUNCT.hasOwnProperty(lower)) { out += PUNCT[lower]; continue; }
            out += ch; // spaces, newlines, unsupported glyphs pass through
        }
        return out;
    }


    var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, TEXTAREA: 1, BUTTON: 1, SVG: 1 };

    function convert(root) {
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: function (node) {
                if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                var p = node.parentElement;
                while (p && p !== root) {
                    if (SKIP_TAGS[p.tagName] || p.classList.contains("mermaid")) return NodeFilter.FILTER_REJECT;
                    p = p.parentElement;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        var nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        nodes.forEach(function (node) {
            node.__plain = node.nodeValue;
            node.nodeValue = toBraille(node.nodeValue);
        });
        return nodes;
    }

    function revert(converted) {
        converted.forEach(function (node) {
            if (typeof node.__plain === "string") node.nodeValue = node.__plain;
        });
    }

    function init() {
        // Only offer Braille mode on journal entries and the CV
        var targets = [];
        var post = document.querySelector(".post-single");
        if (post && !document.body.classList.contains("list")) targets.push(post);
        var cv = document.querySelector(".cv-page");
        if (cv) targets.push(cv);
        if (!targets.length) return;

        var btn = document.createElement("button");
        btn.className = "braille-toggle";
        btn.type = "button";
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = "⠠⠃ Braille view";
        btn.title = "Toggle Grade 1 English Braille rendering";

        var converted = [];
        var on = false;
        btn.addEventListener("click", function () {
            on = !on;
            if (on) {
                targets.forEach(function (t) { converted = converted.concat(convert(t)); });
                document.documentElement.classList.add("braille-on");
            } else {
                revert(converted);
                converted = [];
                document.documentElement.classList.remove("braille-on");
            }
            btn.setAttribute("aria-pressed", String(on));
        });

        var anchor = cv
            ? cv.querySelector(".cv-contact")
            : document.querySelector(".post-header h1");
        if (anchor && anchor.parentNode) {
            if (cv) {
                anchor.appendChild(btn);
            } else {
                btn.classList.add("braille-toggle-post");
                anchor.parentNode.insertBefore(btn, anchor.nextSibling);
            }
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
