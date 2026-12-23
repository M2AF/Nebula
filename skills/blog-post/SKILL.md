---
name: blog-post
description: Write a blog post or article on a topic. Plans a Markdown outline, checks it, writes the full post from the outline, checks the post, then returns the requested post; alternative titles and social hooks are optional when requested.
---

# Blog post

Use this for requests to write a blog post, article, newsletter piece or long-form explainer on a topic.

1. Call `workflow_run` with name `blog-post`. Put the user's request in `request`, in their words, including the
   audience, tone and length they asked for. Put any facts, notes or file contents the post must use in `context`.
2. Check the finished result against the user's scope, facts and requested format; present the post, repairing unsupported extras or clear defects when the available workflow allows.
3. Add alternative titles or social hooks only when requested or included in the agreed deliverable. Preserve a request for the post alone, exact length or output-only text.
4. If the result says a step is still flagged after every attempt, tell the user what the check flagged.

Do not write the outline or the post yourself; the workflow does that and checks each part.

```workflow
{
  "steps": [
    {
      "id": "outline",
      "output": "outline",
      "prompt": "Write a Markdown outline for a blog post.\n\nRequest: {{request}}\n\nFacts to use (may be empty): {{context}}\n\nThe outline must have:\n- a title line starting with \"# \"\n- a section \"## Introduction\" with 1-2 bullets\n- 4 to 6 main sections, each a \"## \" heading with 2-3 bullets of what it covers\n- a section \"## Conclusion\" with 1-2 bullets\nFit the audience, tone and length the request asks for. Output only the outline.",
      "check": {
        "require": [
          { "pattern": "^# \\S", "message": "a title line starting with \"# \"" },
          { "pattern": "^## Introduction", "message": "a \"## Introduction\" section" },
          { "pattern": "^## Conclusion", "message": "a \"## Conclusion\" section" },
          { "pattern": "(?:^## (?!Introduction|Conclusion).+[\\s\\S]*?){4}", "message": "at least 4 main \"## \" sections between the introduction and conclusion" }
        ],
        "prompt": "Request: {{request}}\n\nOutline:\n{{outline}}\n\nRequirements: the outline is about what the request asks for, fits its audience and tone, its main sections do not repeat each other, and each section has 2-3 concrete bullets. Reply ok, or retry and list the problems.",
        "attempts": 3
      }
    },
    {
      "id": "post",
      "output": "post",
      "prompt": "Write the complete blog post in Markdown from this outline.\n\nRequest: {{request}}\n\nFacts to use (may be empty): {{context}}\n\nOutline:\n{{outline}}\n\nRules:\n- Start with the outline's title as the \"# \" line, then one or two introduction paragraphs (no heading needed).\n- Then the outline's main sections as \"## \" headings in the same order, ending with \"## Conclusion\".\n- Write real paragraphs under every heading; cover every bullet; explain both how and why.\n- Fit the audience, tone and length the request asks for; if it gives no length, aim for 700-1200 words.\n- Only use facts you are sure of or that were given; do not invent statistics, quotes or sources.\n- Output only the post.",
      "check": {
        "require": [
          { "pattern": "^# \\S", "message": "a title line that starts with \"# \"" },
          { "pattern": "^# [^\\n]+\\n+(?:## Introduction[^\\n]*\\n+)?[^#\\s]", "message": "introduction paragraphs directly under the \"# \" title line, before the first \"## \" heading" },
          { "pattern": "^## Conclusion", "message": "a heading line \"## Conclusion\" followed by the closing paragraphs" },
          { "pattern": "(?:\\S+\\s+){400}", "message": "a full post of at least 400 words" }
        ],
        "prompt": "Outline:\n{{outline}}\n\nPost:\n{{post}}\n\nRequirements: the introduction may be plain paragraphs under the title; every other outline section appears as a heading with real paragraphs under it, the post fits the request ({{request}}), and it contains no made-up statistics, quotes or sources. Reply ok, or retry and list the specific fixes.",
        "attempts": 3
      }
    }
  ],
  "result": "post"
}
```
