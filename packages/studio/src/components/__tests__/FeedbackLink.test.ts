import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  FeedbackFooter,
  FeedbackHeaderLink,
  FeedbackSidebarItem,
} from "../FeedbackLink";
import { setAppLanguage } from "../../lib/app-language";

describe("FeedbackLink", () => {
  afterEach(() => setAppLanguage("zh"));

  it("points every entry at the feedback mailbox", () => {
    expect(FEEDBACK_EMAIL).toBe("contact@fossradar.com");
    expect(FEEDBACK_MAILTO).toMatch(/^mailto:contact@fossradar\.com\?subject=/);
  });

  it("renders the header call-to-action with 反馈与支持", () => {
    setAppLanguage("zh");
    const html = renderToStaticMarkup(React.createElement(FeedbackHeaderLink));
    expect(html).toContain('href="mailto:contact@fossradar.com');
    expect(html).toContain("反馈与支持");
    expect(html).toContain('data-testid="feedback-header-link"');
  });

  it("renders the sidebar entry with 问题反馈 and the mailbox", () => {
    setAppLanguage("zh");
    const html = renderToStaticMarkup(React.createElement(FeedbackSidebarItem));
    expect(html).toContain('href="mailto:contact@fossradar.com');
    expect(html).toContain("问题反馈");
    expect(html).toContain("contact@fossradar.com");
  });

  it("renders the dashboard footer with 反馈与支持 and the mailbox", () => {
    setAppLanguage("zh");
    const html = renderToStaticMarkup(React.createElement(FeedbackFooter));
    expect(html).toContain('href="mailto:contact@fossradar.com');
    expect(html).toContain("反馈与支持");
    expect(html).toContain("contact@fossradar.com");
    expect(html).toContain("砚舟小说工作台");
  });

  it("switches the visible copy to English while keeping the mailto link", () => {
    setAppLanguage("en");
    const header = renderToStaticMarkup(React.createElement(FeedbackHeaderLink));
    const sidebar = renderToStaticMarkup(React.createElement(FeedbackSidebarItem));
    expect(header).toContain("Feedback &amp; Support");
    expect(sidebar).toContain("Feedback");
    expect(header).toContain("mailto:contact@fossradar.com");
    expect(sidebar).toContain("mailto:contact@fossradar.com");
  });
});
