---
title: Typeform respondent interactions
description: First-party sources for guided questions, choices, keyboard controls and motion in Rowflare forms.
order: 90
---

# Typeform respondent interactions

## What the respondent sees

Typeform treats a question or a statement as a page by default. Authors can also group questions on one page. A statement can introduce a section without collecting an answer. On the last page, Submit replaces the normal forward action, even when that page is a statement. See [form pages](https://help.typeform.com/hc/en-us/articles/38099463383188-How-to-add-multiple-questions-to-a-form-page) and [the Submit button](https://help.typeform.com/hc/en-us/articles/360054352131-The-Submit-button).

Typeform puts a horizontal [progress bar](https://help.typeform.com/hc/en-us/articles/360051557892-Activate-the-Progress-bar) at the top and [navigation arrows](https://help.typeform.com/hc/en-us/articles/360053850492-Navigation-arrows) at the bottom right. The [Create form API](https://www.typeform.com/developers/create/reference/create-form/) separates question numbers, navigation visibility, key hints and progress. It supports progress expressed as a proportion or percentage.

The [Embed SDK](https://www.typeform.com/developers/embed/configuration/) describes scrolling and swiping between questions. By default an unanswered required question blocks forward navigation. Typeform also offers [free navigation](https://help.typeform.com/hc/en-us/articles/14006254007572-Let-your-respondents-navigate-through-your-form-freely-before-submitting-it), which defers some checks until submission.

## Keyboard and choice behavior

Typeform documents Tab, Space and arrow controls for choices. Visible letters select the corresponding answers. Hiding letters disables the single-letter shortcuts. See [keyboard shortcuts](https://help.typeform.com/hc/en-us/articles/4410017947412-Keyboard-shortcuts-and-text-formatting-in-Typeform) and [letters on answers](https://help.typeform.com/hc/en-us/articles/12814361189396-Show-or-hide-the-letters-on-answers-in-your-form).

The [English renderer messages](https://renderer-assets.typeform.com/form-translations-en-json.a7a15483b3c6f211.renderer.js) specify Enter to continue, Shift+Enter for a line break, and Ctrl+Enter or Command+Enter to submit. The relevant keys are `label.buttonHint.default`, `block.longText.hint`, `label.buttonHint.submit` and `label.buttonHint.submit-mac`.

Typeform describes both explicit continuation and automatic advancement in [form pages](https://help.typeform.com/hc/en-us/articles/38099463383188-How-to-add-multiple-questions-to-a-form-page). It also describes [automatic advancement for preselected answers](https://help.typeform.com/hc/en-us/articles/4410202791060-Preselect-answers-through-form-links-for-advanced-users). Neither source specifies a universal delay for manual selection. [Submission requires a separate action](https://help.typeform.com/hc/en-us/articles/360054352131-The-Submit-button).

## Motion evidence

The [theme API](https://www.typeform.com/developers/create/reference/create-theme/) and [Embed SDK configuration](https://www.typeform.com/developers/embed/configuration/) do not define question transition timing. The [SDK callbacks](https://www.typeform.com/developers/embed/callbacks/) report changes to the current question and its height, not the animation curve.

The following observations apply to the specific assets referenced by [Typeform's developer form](https://developerplatform.typeform.com/to/Xc7NMh). They are not a public API contract. The [form renderer](https://renderer-assets.typeform.com/form.7a8e2e5eb2c1ff03.renderer.js) places neighboring blocks one viewport above or below the active block. Its transition branches include these values, resolved through module `43710` of the [renderer runtime](https://renderer-assets.typeform.com/modern-renderer.f82d7b85666b951c.js):

| Branch | Transform | Opacity |
| --- | --- | --- |
| Vertical slide with fade | 600 ms, `ease` | 300 ms, `ease` |
| Vertical slide without fade | 1000 ms, `cubic-bezier(0.53, 0, 0, 1)` | None specified in this branch |
| Fade only | None | 300 ms, `ease` |

These are source observations, not browser measurements. The runtime exports `PH` as 600 and `qI` as 1000. The fade uses half of `PH`. The code does not imply that all respondents see the same branch.

## Rowflare decisions

- [FormResponse](../src/web/pages/PublicForm.tsx) shares guided mode between the builder preview and public form. The bar measures completed steps, including text blocks. It reaches 100 percent after successful submission. The counter identifies the current step.
- [GuidedChoices](../src/web/pages/GuidedChoices.tsx) shows lettered buttons for up to 12 options. Larger lists keep the searchable picker. Letter shortcuts apply only while the list has focus. Single selections advance after 200 ms for pointer input. Multiple selections and the final step require confirmation.
- [FormResponse](../src/web/pages/PublicForm.tsx) limits vertical swipes to noninteractive areas on pages that fit their scroll container. Swipes and navigation arrows never submit. Long text uses Shift+Enter for new lines on intermediate questions. Ordinary Enter also inserts a newline on the last long-text question.
- [Form styles](../src/web/pages/pages.css) move questions by their own height rather than the viewport height so the same transition fits a preview dialog. Both questions slide for 250 ms with the same ease-in-out curve. [FormResponse](../src/web/pages/PublicForm.tsx) keeps the previous question mounted during navigation by keyboard, pointer or swipe. Reduced motion keeps the fade and removes translation. These timings and the choice threshold are Rowflare decisions, not Typeform defaults.
