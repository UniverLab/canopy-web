// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { bellCountLabel, renderNotifBell, renderTopbar } from "../src/chrome.js";
import { dayHeading, renderNotificationGroups } from "../src/notification-sheet.js";
import type { NotificationItem } from "../src/notification-protocol.js";

const base = {
  login: "octo",
  hostLabel: "demo host",
  presence: "online" as const,
  connectionState: "connected",
  link: "wifi" as const,
  signOutError: null,
  accountOpen: false,
};

function item(id: string, createdAt: number, readAt: number | null = null): NotificationItem {
  return {
    id,
    kind: "file_received",
    title: `Title ${id}`,
    body: "body",
    graph_id: null,
    session_id: "s",
    file_id: "f",
    created_at: createdAt,
    read_at: readAt,
  };
}

describe("notification bell", () => {
  it("is absent without the feature and present with a count", () => {
    expect(renderTopbar({ ...base, bell: null })).not.toContain("notif-bell");
    const html = renderTopbar({ ...base, bell: { count: 3 } });
    expect(html).toContain('id="notif-bell"');
    expect(html).toContain('aria-label="Notifications, 3 unread"');
    expect(html).toContain(">3</span>");
  });

  it("shows 9+ from ten on and no badge at zero", () => {
    expect(bellCountLabel(9)).toBe("9");
    expect(bellCountLabel(10)).toBe("9+");
    expect(bellCountLabel(0)).toBe("");
    expect(renderNotifBell(0)).not.toContain("notif-count");
  });

  it("labels day headings Today, Yesterday, then the date", () => {
    const now = new Date(2026, 5, 10, 12).getTime();
    expect(dayHeading(new Date(2026, 5, 10, 1).getTime(), now)).toBe("Today");
    expect(dayHeading(new Date(2026, 5, 9, 23).getTime(), now)).toBe("Yesterday");
    expect(dayHeading(new Date(2026, 5, 1, 9).getTime(), now)).not.toBe("Today");
  });

  it("marks unread rows with a dot and says so for screen readers, and says a gone target", () => {
    const now = new Date(2026, 5, 10, 12).getTime();
    const html = renderNotificationGroups([item("a", now), item("b", now, now)], new Set(["b"]), now);
    expect(html).toContain("notif-dot");
    expect(html).toContain('<span class="sr-only">unread</span>');
    expect(html).toContain("No longer available");
    expect(html.match(/notif-dot/g)).toHaveLength(1);
  });
});
