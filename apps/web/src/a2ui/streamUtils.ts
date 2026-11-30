export interface ExtractedUiStreamText {
  displayText: string;
  hasStreamingA2uiBlock: boolean;
}

const COMPLETE_A2UI_BLOCK_REGEX = /<a2ui\b[^>]*>[\s\S]*?<\/a2ui>/gi;
const OPEN_A2UI_TAIL_REGEX = /<a2ui\b[^>]*>[\s\S]*$/i;

/**
 * Strips compiled `<a2ui>...</a2ui>` Express DSL blocks from conversational chat
 * markdown so the user sees clean prose + live interactive A2UI Surfaces instead
 * of raw DSL text. Detects unclosed `<a2ui>` tails during streaming.
 */
export function prepareChatTextForA2uiDisplay(text: string): ExtractedUiStreamText {
  if (!text) {
    return { displayText: "", hasStreamingA2uiBlock: false };
  }

  let cleaned = text.replace(COMPLETE_A2UI_BLOCK_REGEX, "");
  let hasStreamingA2uiBlock = false;

  if (OPEN_A2UI_TAIL_REGEX.test(cleaned)) {
    hasStreamingA2uiBlock = true;
    cleaned = cleaned.replace(OPEN_A2UI_TAIL_REGEX, "");
  }

  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return {
    displayText: cleaned,
    hasStreamingA2uiBlock,
  };
}
