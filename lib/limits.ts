/** Input limits for /api/chat, shared with the browser so the input box agrees. */

export const MAX_MESSAGE_CHARS = 1000;

/** Generous for the JSON around a 1000-character message, tiny for anything else. */
export const MAX_BODY_BYTES = 8 * 1024;
