/** Syntax highlighting shared by the staging and commit diff views. */
import hljs from 'highlight.js/lib/core';
import typescriptLang from 'highlight.js/lib/languages/typescript';
import javascriptLang from 'highlight.js/lib/languages/javascript';
import rustLang from 'highlight.js/lib/languages/rust';
import cssLang from 'highlight.js/lib/languages/css';
import jsonLang from 'highlight.js/lib/languages/json';
import xmlLang from 'highlight.js/lib/languages/xml';
import bashLang from 'highlight.js/lib/languages/bash';
import markdownLang from 'highlight.js/lib/languages/markdown';
import yamlLang from 'highlight.js/lib/languages/yaml';
import sqlLang from 'highlight.js/lib/languages/sql';
import pythonLang from 'highlight.js/lib/languages/python';
import goLang from 'highlight.js/lib/languages/go';
import { escapeHtml } from './html-escape.js';

hljs.registerLanguage('typescript', typescriptLang);
hljs.registerLanguage('javascript', javascriptLang);
hljs.registerLanguage('rust', rustLang);
hljs.registerLanguage('css', cssLang);
hljs.registerLanguage('json', jsonLang);
hljs.registerLanguage('xml', xmlLang);
hljs.registerLanguage('bash', bashLang);
hljs.registerLanguage('markdown', markdownLang);
hljs.registerLanguage('yaml', yamlLang);
hljs.registerLanguage('sql', sqlLang);
hljs.registerLanguage('python', pythonLang);
hljs.registerLanguage('go', goLang);

const extToLang: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  rs: 'rust',
  css: 'css',
  scss: 'css',
  less: 'css',
  json: 'json',
  html: 'xml',
  svg: 'xml',
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
  py: 'python',
  go: 'go',
};

/** Maps a file path to a highlight.js language id, or null when it has none registered. */
export function highlightLanguageForPath(path: string | null): string | null {
  if (!path) return null;
  const ext = path.split('.').pop()?.toLowerCase();
  if (!ext) return null;
  return extToLang[ext] ?? null;
}

/** Highlights one line of code as HTML; falls back to escaped plain text. */
export function highlightCode(code: string, language: string | null): string {
  if (!language || !code) return escapeHtml(code);
  try {
    return hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}
