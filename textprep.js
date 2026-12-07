// Text vorbereiten: Markdown/LaTeX (z. B. aus Chat-Antworten) → Klartext, den der Buchstaben-Setzer versteht.
// Hoch-/Tiefstellung: Unicode (x², aₙ), wenn alle Zeichen eine Form haben (≤ 4 Zeichen), sonst Marken aus dem
// privaten Unicode-Bereich: U+E000 = hoch an, U+E001 = tief an, U+E002 = Index aus (verschachtelbar).
const TextPrep = (() => {
  const SUP_ON = '', SUB_ON = '', IDX_OFF = '';
  const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' };
  const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
    a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', h: 'ₕ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', p: 'ₚ', s: 'ₛ', t: 'ₜ', i: 'ᵢ', j: 'ⱼ', r: 'ᵣ', u: 'ᵤ', v: 'ᵥ' };
  const SYM = {
    cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒',
    Leftrightarrow: '⇔', leftrightarrow: '↔', implies: '⇒', iff: '⇔', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', equiv: '≡', sim: '~', propto: '∝', partial: '∂', nabla: '∇', int: '∫', iint: '∫∫', oint: '∫', sum: '∑', prod: '∏',
    in: '∈', notin: '∉', cup: '∪', cap: '∩', subset: '⊂', emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', angle: '∠',
    perp: '⊥', parallel: '∥', cdots: '⋯', ldots: '…', dots: '…', circ: '°', degree: '°', prime: "'", ast: '*', star: '*',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'θ',
    kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ',
    psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    '%': '%', '{': '{', '}': '}', '$': '$', '&': '&', '#': '#', '_': '_',
  };
  const FUNCS = ['sin', 'cos', 'tan', 'cot', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'log', 'ln', 'lg', 'exp', 'lim', 'max',
    'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg'];
  const ACCENT = { vec: '⃗', overrightarrow: '⃗', overline: '̅', bar: '̅', dot: '̇', ddot: '̈', hat: '̂', widehat: '̂', tilde: '̃', widetilde: '̃' };
  const SPACE = { ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', quad: '  ', qquad: '   ', left: '', right: '', big: '', Big: '', bigl: '', bigr: '', displaystyle: '', limits: '', nolimits: '' };

  // {…} ab Position i lesen (oder ein einzelnes Zeichen / einen Befehl); → [Inhalt, Position danach]
  function group(s, i) {
    while (s[i] === ' ') i++;
    if (s[i] === '{') {
      let d = 0, j = i;
      for (; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '{') d++;
        else if (s[j] === '}' && --d === 0) break;
      }
      return [s.slice(i + 1, j), j + 1];
    }
    if (s[i] === '\\') {
      const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i));
      return [m[0], i + m[0].length];
    }
    return [s[i] || '', i + 1];
  }
  const compound = (t) => !/^[\p{L}\p{N}.,]*$/u.test(t) || /[+\-·×/ ]/.test(t);
  const wrap = (t) => (compound(t) ? '(' + t + ')' : t);

  function index(t, sup) {
    const map = sup ? SUP : SUB;
    const chars = [...t];
    if (chars.length && chars.length <= 4 && chars.every((c) => map[c])) return chars.map((c) => map[c]).join('');
    return (sup ? SUP_ON : SUB_ON) + t + IDX_OFF;
  }

  // LaTeX-Ausdruck → Klartext
  function latex(s) {
    let out = '', i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        const m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i));
        const cmd = m[1];
        i += m[0].length;
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
          const [a, i1] = group(s, i); const [b, i2] = group(s, i1); i = i2;
          out += wrap(latex(a)) + '/' + wrap(latex(b));
        } else if (cmd === 'sqrt') {
          let n = '';
          if (s[i] === '[') { const j = s.indexOf(']', i); n = latex(s.slice(i + 1, j)); i = j + 1; }
          const [a, i1] = group(s, i); i = i1;
          const t = latex(a);
          out += (n ? index(n, true) : '') + '√' + (t.length > 1 ? '(' + t + ')' : t);
        } else if (ACCENT[cmd]) {
          const [a, i1] = group(s, i); i = i1;
          out += latex(a) + ACCENT[cmd];
        } else if (cmd === 'mathbb') {
          const [a, i1] = group(s, i); i = i1;
          out += a.replace(/[A-Z]/g, (ch) => ({ R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ' }[ch] || ch));
        } else if (['text', 'mathrm', 'mathbf', 'mathit', 'textbf', 'textit', 'operatorname', 'mathsf', 'mathcal', 'boldsymbol', 'emph'].includes(cmd)) {
          const [a, i1] = group(s, i); i = i1;
          out += cmd.startsWith('text') || cmd === 'emph' ? a : latex(a);
        } else if (FUNCS.includes(cmd)) {
          out += cmd;
        } else if (cmd in SYM) {
          out += SYM[cmd];
        } else if (cmd in SPACE) {
          out += SPACE[cmd];
        } else if (cmd === '\\') {
          out += '\n';
        }   // unbekannte Befehle weglassen
      } else if (c === '^' || c === '_') {
        const [a, i1] = group(s, i + 1); i = i1;
        out += index(latex(a), c === '^');
      } else if (c === '{' || c === '}') {
        i++;
      } else if (c === '&') {
        out += ' '; i++;
      } else {
        out += c; i++;
      }
    }
    return out.replace(/ {2,}/g, ' ');
  }

  function markdown(t) {
    const lines = t.split('\n');
    const out = [];
    let fence = false;
    for (let ln of lines) {
      if (/^\s*```/.test(ln)) { fence = !fence; continue; }
      if (!fence) {
        if (/^\s*([-*_]\s*){3,}$/.test(ln)) continue;                       // Trennlinie
        if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(ln)) continue;   // Tabellen-Trennzeile
        ln = ln.replace(/^\s{0,3}#{1,6}\s+/, '')        // Überschrift
          .replace(/^\s*>\s?/, '')                     // Zitat
          .replace(/^(\s*)([-*+•]|\d+[.)])\s+/, '$1');   // Aufzählung
        if (/\|/.test(ln) && /^\s*\|.*\|\s*$/.test(ln)) ln = ln.replace(/^\s*\||\|\s*$/g, '').split('|').map((x) => x.trim()).join('  ');
        ln = ln.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[^\\*])\*(?!\s)([^*]+?)\*/g, '$1$2').replace(/(^|\W)_(?!\s)([^_]+?)_(?=\W|$)/g, '$1$2')
          .replace(/`([^`]*)`/g, '$1').replace(/~~(.+?)~~/g, '$1');
      }
      out.push(ln);
    }
    return out.join('\n');
  }

  function prepare(text) {
    try {
      let t = String(text || '').replace(/\r\n?/g, '\n');
      t = t.replace(/[​-‍⁠﻿︀-️]/g, '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\t/g, '  ');
      // LaTeX zuerst (enthält _ und *, die sonst als Markdown gelten würden)
      t = t.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => latex(m)).replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => latex(m))
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => latex(m)).replace(/(^|[^\\$])\$([^$\n]+?)\$/g, (_, a, m) => a + latex(m));
      t = markdown(t);
      return t.replace(/\n{3,}/g, '\n\n').replace(/[  ]+\n/g, '\n').trim();
    } catch (e) {
      console.warn('Textvorbereitung', e);
      return String(text || '');
    }
  }

  return { prepare, latex, SUP_ON, SUB_ON, IDX_OFF };
})();
