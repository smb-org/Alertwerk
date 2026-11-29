import { describe, expect, it } from "vitest";
import { renderChatReply, renderSafeChatReply } from "../../../src/actions/chat_reply";
import { sendChatMessage } from "../../../src/twitch";

describe("chat reply rendering", () => {
  it("renders fixed placeholders and omits blocked names", () => {
    expect(renderChatReply("Hallo {name}: {command} {args}", {
      name: "Ada", command: "!hallo", args: "Welt"
    }, true)).toBe("Hallo:");
  });

  it("drops blocked viewer message and args alongside the name", () => {
    expect(renderChatReply("Danke {name}: {message} {args}", {
      name: "Blocked", message: "private text", args: "private args"
    }, true)).toBe("Danke:");
  });

  it("drops unsafe viewer text, block terms, URLs, and leading bot commands", () => {
    expect(renderSafeChatReply("Danke {name}: {message}", { name: "Mira", message: "bad<word" }, false,
      ["badword"])).toBeNull();
    expect(renderSafeChatReply("Danke {message}", { message: "https://unsafe.example" }, false, []))
      .toBeNull();
    for (const value of ["!help", " /settings", "\u200b.commands", "／commands"]) {
      expect(renderSafeChatReply("{message}", { message: value }, false, [])).toBeNull();
    }
  });

  it("applies the action-specific final cap for chat and webhook templates", () => {
    expect(renderSafeChatReply("{message}", { message: "x".repeat(240) }, false, [], 80)).toHaveLength(80);
    expect(renderSafeChatReply("x".repeat(500), {}, false, [], 1_900)).toHaveLength(500);
  });

  it("sends through Helix with the broadcaster as sender and reads is_sent", async () => {
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.twitch.tv/helix/chat/messages");
      expect(init?.redirect).toBe("manual");
      expect(JSON.parse(String(init?.body))).toEqual({ broadcaster_id: "channel", sender_id: "channel",
        message: "hello", reply_parent_message_id: "trigger" });
      return Response.json({ data: [{ is_sent: true, drop_reason: null }] });
    };
    await expect(sendChatMessage({ broadcasterId: "channel", senderId: "channel", token: "user-token",
      clientId: "client", message: "hello", replyParentMessageId: "trigger", fetcher }))
      .resolves.toEqual({ sent: true, status: 200 });
  });
});
