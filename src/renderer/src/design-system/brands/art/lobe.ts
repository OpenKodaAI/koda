/*
 * AI provider and model logos from @lobehub/icons-static-svg (MIT). Each file is imported on its
 * own with `?raw`, so only these SVGs are bundled. `*-color` files carry the vendor's colours.
 */
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg?raw';
import claude from '@lobehub/icons-static-svg/icons/claude.svg?raw';
import claudeColor from '@lobehub/icons-static-svg/icons/claude-color.svg?raw';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek.svg?raw';
import deepseekColor from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw';
import gemini from '@lobehub/icons-static-svg/icons/gemini.svg?raw';
import geminiColor from '@lobehub/icons-static-svg/icons/gemini-color.svg?raw';
import gemma from '@lobehub/icons-static-svg/icons/gemma.svg?raw';
import gemmaColor from '@lobehub/icons-static-svg/icons/gemma-color.svg?raw';
import google from '@lobehub/icons-static-svg/icons/google.svg?raw';
import googleColor from '@lobehub/icons-static-svg/icons/google-color.svg?raw';
import grok from '@lobehub/icons-static-svg/icons/grok.svg?raw';
import kimi from '@lobehub/icons-static-svg/icons/kimi.svg?raw';
import kimiColor from '@lobehub/icons-static-svg/icons/kimi-color.svg?raw';
import meta from '@lobehub/icons-static-svg/icons/meta.svg?raw';
import metaColor from '@lobehub/icons-static-svg/icons/meta-color.svg?raw';
import minimax from '@lobehub/icons-static-svg/icons/minimax.svg?raw';
import minimaxColor from '@lobehub/icons-static-svg/icons/minimax-color.svg?raw';
import mistral from '@lobehub/icons-static-svg/icons/mistral.svg?raw';
import mistralColor from '@lobehub/icons-static-svg/icons/mistral-color.svg?raw';
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg?raw';
import openai from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg?raw';
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg?raw';
import qwen from '@lobehub/icons-static-svg/icons/qwen.svg?raw';
import qwenColor from '@lobehub/icons-static-svg/icons/qwen-color.svg?raw';
import xai from '@lobehub/icons-static-svg/icons/xai.svg?raw';
import { fromSvg } from './parse';

export const lobe = {
  anthropic: fromSvg(anthropic),
  claude: fromSvg(claude),
  claudeColor: fromSvg(claudeColor),
  deepseek: fromSvg(deepseek),
  deepseekColor: fromSvg(deepseekColor),
  gemini: fromSvg(gemini),
  geminiColor: fromSvg(geminiColor),
  gemma: fromSvg(gemma),
  gemmaColor: fromSvg(gemmaColor),
  google: fromSvg(google),
  googleColor: fromSvg(googleColor),
  grok: fromSvg(grok),
  kimi: fromSvg(kimi),
  kimiColor: fromSvg(kimiColor),
  meta: fromSvg(meta),
  metaColor: fromSvg(metaColor),
  minimax: fromSvg(minimax),
  minimaxColor: fromSvg(minimaxColor),
  mistral: fromSvg(mistral),
  mistralColor: fromSvg(mistralColor),
  ollama: fromSvg(ollama),
  openai: fromSvg(openai),
  opencode: fromSvg(opencode),
  openrouter: fromSvg(openrouter),
  qwen: fromSvg(qwen),
  qwenColor: fromSvg(qwenColor),
  xai: fromSvg(xai),
};
