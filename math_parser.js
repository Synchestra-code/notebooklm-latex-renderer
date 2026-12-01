/**
 * Pure LaTeX / mhchem text-segment parser for Gemini Notebook & NotebookLM.
 *
 * Handles:
 * - Display math: $$...$$ and \[...\]
 * - Inline math: \(...\) and $...$ (with Pandoc/GFM-style currency protection)
 * - Standalone mhchem chemistry/unit macros: \ce{...} and \pu{...}
 *
 * Works both in browser content scripts (globalThis.NLMLatexParser)
 * and in Node.js (module.exports) for unit testing.
 */
(function (root) {
  'use strict';

  /**
   * Fast pre-check before running the full tokenizer.
   * @param {string} text
   * @param {{ enableSingleDollar?: boolean, enableMhchem?: boolean }} [options]
   * @returns {boolean}
   */
  function containsPotentialMath(text, options) {
    if (!text || text.length < 3) return false;
    if (text.includes('$$')) return true;
    if (text.includes('\\(') || text.includes('\\[')) return true;
    const opts = options || {};
    if (opts.enableSingleDollar !== false && text.includes('$')) return true;
    if (opts.enableMhchem !== false && (text.includes('\\ce{') || text.includes('\\pu{'))) {
      return true;
    }
    return false;
  }

  /**
   * Checks whether index `pos` is preceded by an odd number of backslashes.
   * @param {string} text
   * @param {number} pos
   * @returns {boolean}
   */
  function isEscaped(text, pos) {
    let count = 0;
    let i = pos - 1;
    while (i >= 0 && text[i] === '\\') {
      count++;
      i--;
    }
    return count % 2 === 1;
  }

  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  }

  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function isAlphaNum(ch) {
    return (
      (ch >= '0' && ch <= '9') ||
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z')
    );
  }

  /**
   * Finds the closing delimiter `delim` starting from `fromIndex`,
   * ignoring escaped occurrences and optionally disallowing blank lines.
   * @param {string} text
   * @param {number} fromIndex
   * @param {string} delim
   * @param {boolean} allowBlankLines
   * @returns {number} index of closing delimiter, or -1 if not found
   */
  function findClosingDelimiter(text, fromIndex, delim, allowBlankLines) {
    let idx = fromIndex;
    while (idx < text.length) {
      const found = text.indexOf(delim, idx);
      if (found === -1) return -1;

      if (!allowBlankLines) {
        const slice = text.slice(fromIndex, found);
        if (slice.includes('\n\n')) return -1;
      }

      if (!isEscaped(text, found)) {
        return found;
      }
      idx = found + delim.length;
    }
    return -1;
  }

  /**
   * Finds a valid closing single `$` starting after `openIndex`,
   * applying Pandoc/GFM rules to avoid false positives on currency like "$5 and $10".
   * @param {string} text
   * @param {number} openIndex
   * @returns {number} index of closing '$', or -1
   */
  function findClosingSingleDollar(text, openIndex) {
    const start = openIndex + 1;
    if (start >= text.length) return -1;

    // Opening '$' must not be followed by whitespace or another '$'
    if (isWhitespace(text[start]) || text[start] === '$') return -1;

    // Opening '$' immediately preceded by alphanumeric (e.g. "US$5", "C$10") is currency
    if (openIndex > 0 && isAlphaNum(text[openIndex - 1])) return -1;

    let i = start;
    while (i < text.length) {
      // Do not span blank lines in inline single-dollar math
      if (text[i] === '\n' && text[i + 1] === '\n') {
        return -1;
      }
      if (text[i] === '$' && !isEscaped(text, i)) {
        // Ignore '$$' inside single-dollar scan
        if (text[i + 1] === '$') {
          i += 2;
          continue;
        }
        const prev = text[i - 1];
        const next = text[i + 1];
        // Closing '$' must not be preceded by whitespace and must not be followed by a digit
        if (!isWhitespace(prev) && !(next !== undefined && isDigit(next))) {
          return i;
        }
      }
      i++;
    }
    return -1;
  }

  /**
   * Finds the matching closing brace '}' for a macro like \ce{...} or \pu{...},
   * supporting arbitrarily nested braces.
   * @param {string} text
   * @param {number} openBraceIndex Index of the opening '{'
   * @returns {number} Index of matching '}', or -1
   */
  function findMatchingBrace(text, openBraceIndex) {
    if (text[openBraceIndex] !== '{') return -1;
    let depth = 1;
    let i = openBraceIndex + 1;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === '{' && !isEscaped(text, i)) {
        depth++;
      } else if (ch === '}' && !isEscaped(text, i)) {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return -1;
  }

  /**
   * Splits a text string into alternating plain-text and math segments.
   *
   * @param {string} text
   * @param {{ enableSingleDollar?: boolean, enableMhchem?: boolean }} [options]
   * @returns {Array<{ type: 'text' | 'math', value: string, display?: boolean, raw?: string }>}
   */
  function splitMathSegments(text, options) {
    const opts = {
      enableSingleDollar: true,
      enableMhchem: true,
      ...(options || {}),
    };

    if (!containsPotentialMath(text, opts)) {
      return [{ type: 'text', value: text }];
    }

    const segments = [];
    let buffer = '';
    let i = 0;

    function flushBuffer() {
      if (buffer.length > 0) {
        segments.push({ type: 'text', value: buffer });
        buffer = '';
      }
    }

    while (i < text.length) {
      // 1. Display math: $$...$$
      if (text[i] === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
        const close = findClosingDelimiter(text, i + 2, '$$', true);
        if (close !== -1) {
          const expr = text.slice(i + 2, close).trim();
          if (expr.length > 0) {
            flushBuffer();
            segments.push({
              type: 'math',
              value: expr,
              display: true,
              raw: text.slice(i, close + 2),
            });
            i = close + 2;
            continue;
          }
        }
        buffer += '$$';
        i += 2;
        continue;
      }

      // 2. Display math: \[...\]
      if (text[i] === '\\' && text[i + 1] === '[' && !isEscaped(text, i)) {
        const close = findClosingDelimiter(text, i + 2, '\\]', true);
        if (close !== -1) {
          const expr = text.slice(i + 2, close).trim();
          if (expr.length > 0) {
            flushBuffer();
            segments.push({
              type: 'math',
              value: expr,
              display: true,
              raw: text.slice(i, close + 2),
            });
            i = close + 2;
            continue;
          }
        }
      }

      // 3. Inline math: \(...\)
      if (text[i] === '\\' && text[i + 1] === '(' && !isEscaped(text, i)) {
        const close = findClosingDelimiter(text, i + 2, '\\)', false);
        if (close !== -1) {
          const expr = text.slice(i + 2, close).trim();
          if (expr.length > 0) {
            flushBuffer();
            segments.push({
              type: 'math',
              value: expr,
              display: false,
              raw: text.slice(i, close + 2),
            });
            i = close + 2;
            continue;
          }
        }
      }

      // 4. Inline math: $...$ (with currency false-positive guard)
      if (opts.enableSingleDollar && text[i] === '$' && !isEscaped(text, i)) {
        const close = findClosingSingleDollar(text, i);
        if (close !== -1) {
          const expr = text.slice(i + 1, close);
          if (expr.trim().length > 0) {
            flushBuffer();
            segments.push({
              type: 'math',
              value: expr,
              display: false,
              raw: text.slice(i, close + 1),
            });
            i = close + 1;
            continue;
          }
        }
      }

      // 5. Standalone chemistry/unit macros: \ce{...} or \pu{...}
      if (
        opts.enableMhchem &&
        text[i] === '\\' &&
        !isEscaped(text, i) &&
        (text.startsWith('\\ce{', i) || text.startsWith('\\pu{', i))
      ) {
        const closeBrace = findMatchingBrace(text, i + 3);
        if (closeBrace !== -1) {
          const expr = text.slice(i, closeBrace + 1);
          flushBuffer();
          segments.push({
            type: 'math',
            value: expr,
            display: false,
            raw: expr,
          });
          i = closeBrace + 1;
          continue;
        }
      }

      buffer += text[i];
      i++;
    }

    flushBuffer();
    return segments;
  }

  const api = {
    containsPotentialMath,
    splitMathSegments,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.NLMLatexParser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
