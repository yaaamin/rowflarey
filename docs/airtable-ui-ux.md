# Airtable UI and UX adaptations for Rowflare

Start with field visibility. In Rowflare, a creator who clicks "Show all" to inspect a grid can also change what an existing public link reveals. The control looks like a display preference, but the server uses the saved view to choose public fields. [HidePanel](../src/web/base/Toolbar.tsx#L164), [updateViewConfig](../src/web/base/client.ts#L849), [sharedPage](../src/worker/base/store.ts#L1037)

This note compares Airtable Help Center workflows with Rowflare source. It does not assess the live interfaces or report user study results. The changes below are proposals, not a specification of Airtable's colors, typography or spacing.

## What to keep

Airtable separates [finding an app][home], [choosing a view of a table][views] and [changing what the grid displays][grid]. Rowflare already has the same basic structure in [Home](../src/web/pages/Home.tsx), [BasePage](../src/web/base/BasePage.tsx) and [ViewToolbar](../src/web/base/Toolbar.tsx). Keep the workspace home, table tabs, view sidebar and toolbar. Give each area a distinct job rather than adding a second navigation system.

Use the [Rowflare design plan](visual-redesign.md) for visual decisions. Keep the 4px spacing scale. Use 12px for counts, 14px for controls and 16px for reading record details. Reserve the strongest emphasis for the selected view and focused cell. Keep active filter counts in text so people can identify a filtered view without relying on color.

## 1. Show who a visibility change affects

Airtable's [grid view guide][grid] describes a searchable field list, a hidden count, bulk actions and automatic saving. The primary field stays visible. Airtable puts link permissions in a separate [Link settings menu][share].

Rowflare already has the field list, count and bulk actions. Its [HidePanel](../src/web/base/Toolbar.tsx#L164) changes the local view immediately and requests a save after 200 milliseconds. [The client](../src/web/base/client.ts#L849) skips that save for users without schema edit access. In contrast, [SortPanel and ViewActions](../src/web/base/Toolbar.tsx#L199) distinguish "Save to shared view" from "Apply for this session" before the change takes effect.

[SharePanel](../src/web/base/Toolbar.tsx#L82) explains anonymous access and offers Copy, Open and Disable link. [The worker](../src/worker/base/store.ts#L1037) reads the saved view on each public page request. It excludes hidden fields and buttons, and limits search to the fields it returns. A session change therefore need not match the public page.

**Proposed change.** Reuse `ViewActions` in `HidePanel`. Keep changes in a draft until the user applies them. Cancel or dismissal should discard the draft. Keep the primary field outside the list.

For a creator with an active public link, show the names of newly visible public fields before saving. For example:

> Anyone with the link will also see Email and Contract value.

Compare the draft with the saved public field set, not the filtered search results in the panel. Exclude buttons. If link status is unknown, say so instead of implying the view is private. Keep the session action free of public warnings because it does not publish changes. Rename "Open" to "Open public view" so users can inspect the saved result.

## 2. Make sort priority editable

Airtable's [sorting guide][sort] describes ordered sort rules, drag handles and direction labels that depend on field type. Users can also copy sort settings from another view.

Rowflare's [SortPanel](../src/web/base/Toolbar.tsx#L199) already edits a draft list. Each rule has a field, a direction and a remove button. Every field uses "First to last" or "Last to first". There is no control to move a rule.

**Proposed change.** Add "Move up" and "Move down" buttons with accessible names that include the field. Keep focus on the moved rule. Label the first rule "Sort by" and later rules "Then by". Use "Earliest first" and "Latest first" for dates and "Lowest first" and "Highest first" for numbers. Keep the existing direction values and save action.

For example, moving Due date above Owner should make the date the first criterion and Owner the tie breaker. Cancel should restore the previous order. Defer copying settings across views. Reordering only needs the current draft and does not require a second view picker.

## 3. Distinguish group summaries from view totals

Airtable's [summary bar guide][summary] describes a menu below each column, functions specific to the field type, group summaries and a whole-field total. A cell or row selection narrows the calculation to that selection.

Rowflare already [offers summary functions by field type](../src/web/base/gridGroups.ts#L118). The grid exposes them in the [column menu](../src/web/base/GlideGrid.tsx#L595) and [renders group values by group path](../src/web/base/GlideGrid.tsx#L230). The [toolbar](../src/web/base/Toolbar.tsx#L43) distinguishes loaded records, pages and total counts. The records in memory are not necessarily the full result.

**Proposed change.** First label the existing menu "Group summary". Add a footer labeled "All matching records" only when the query can return an aggregate over the full filtered result. Reuse `summaryOptions` and `summaryText`. Keep the footer independent of collapsed groups and loaded pages.

Do not add group averages or unique counts to compute a total. A customer in two groups must count once in a view-wide unique count. Defer selection summaries until the grid can distinguish an incomplete selection calculation from a complete one.

## 4. Teach the existing record shortcut

Airtable's [grid view guide][grid] assigns Space to expand a record and Shift+Space to expand a text cell. Rowflare assigns Shift+Space to the **record**. Its [hover button and keyboard handler](../src/web/base/GlideGrid.tsx#L800) agree, but the [record menu](../src/web/base/GlideGrid.tsx#L677) says only "Expand record".

**Proposed change.** Add "Shift+Space" beside "Expand record" in the menu. Keep the current binding. This gives users who expect Airtable's cell shortcut a place to discover the difference without changing the behavior for existing Rowflare users.

## 5. Find a base or view without losing context

Airtable's [home screen][home] separates recently opened apps, starred items and workspaces. Its [view sidebar][organize] separates favorites and personal views from the full list. A favorite is a shortcut. A [personal view][views] has separate configuration rights.

Rowflare's [home page](../src/web/pages/Home.tsx) already searches bases within a workspace. The [view sidebar](../src/web/base/BasePage.tsx) sorts favorites first and marks them with a star. [Browser preferences](visual-redesign.md#workflow-review) do not change the default view.

**Proposed change.** Start with a "Find a view" input above the sidebar list. Filter names within the current table. Keep favorites first and show each match once. Do not switch views as the user types. For zero matches, show "No matching views" and "Clear search". Keep "Search records" in the toolbar. Escape should clear the sidebar search before it closes the mobile sidebar.

For frequent workspace users, try a "Starred bases" section above the base list. Store only base identifiers per account and workspace. Resolve them against the current list of accessible bases. Never show a cached name after access changes. Do not call favorites "Personal views" or imply they give users private copies of records.

## 6. Help users recover when records disappear

[Airtable filters][filters] exclude records from a view without deleting them. Rowflare's [record list](../src/web/base/RecordList.tsx) says "No matching records" when the result count is zero. The [toolbar](../src/web/base/Toolbar.tsx) holds search and filter controls, but [narrow layouts](../src/web/base/base.css) scroll the toolbar horizontally.

**Proposed change.** Put the recovery action beside the empty message. If a search is active, offer "Clear search" first. If filters remain, offer "Review filters" to open the draft editor. Never clear a saved filter as a side effect of clearing search. Only offer "Add record" when the user can create one. Keep request failures separate from zero results.

## 7. Make board changes explicit

Airtable lets users [choose visible card fields and wrap long titles][kanban]. Rowflare already has [card settings](../src/web/base/cards.tsx) and [limits titles to three lines](../src/web/base/views.css). Its [Kanban board](../src/web/base/KanbanView.tsx) updates the grouping field when a card moves between columns. That changes the record, unlike a display preference.

**Proposed change.** Keep the current title limit by default. Offer "Show full titles" as a personal display choice for boards with similar names. Change a menu item such as "Move to Done" to "Set Status to Done" using the actual field name. Keep "Move up" and "Move down" for ordering. Give keyboard and drag users the same confirmation, such as "Status changed to Done", after the write succeeds.

## Suggested rollout and review

1. Address field visibility first. Include the [grid header's Hide field action](../src/web/base/GlideGrid.tsx#L591) in the same scope review. Compare a creator and a user without schema access. Cancel a draft, then inspect the public link in a signed-out browser. Repeat after an explicit save.
2. Try view search, sort reordering, shortcut hints and empty-result recovery with one table containing 30 similarly named views. Ask a user to find a view, change the primary sort and recover a missing record without changing a shared filter. Record incorrect saves and whether the user needed help.
3. Review the home and board proposals with long base names and cards that differ only after the third line. Defer whole-view totals until the query returns complete aggregates.

Follow the [visual review plan](visual-redesign.md) at 390, 768 and 1440 CSS pixels in both themes. Check keyboard focus after dismissing a panel, keyboard access to card actions and whether the active view remains identifiable with the sidebar closed.

## Airtable sources

- [Airtable home screen][home] and [Organizing Airtable views][organize].
- [Getting started with Airtable views][views] and [Filtering records using conditions][filters].
- [Getting started with Airtable kanban views][kanban].

- [Airtable grid view][grid]. See "Hiding or showing fields in a grid view" and "Expanding records in a grid view".
- [Using the view share menu in Airtable][share]. See "Sharing views in Airtable" and "Managing view share link permissions in Airtable".
- [Sorting records in Airtable views][sort]. See "Sorting records in an Airtable view" and "Reordering a sort".
- [Using the summary bar in Airtable views][summary]. See "Choosing summary bar functions", "Summarizing a subset of records in the summary bar" and "Grouped summaries in the summary bar".

[home]: https://support.airtable.com/articles/6915359572-airtable-home-screen
[organize]: https://support.airtable.com/articles/6785808161-organizing-airtable-views
[views]: https://support.airtable.com/articles/5189551686-getting-started-with-airtable-views
[filters]: https://support.airtable.com/articles/9290731839-filtering-records-using-conditions
[kanban]: https://support.airtable.com/articles/9686375912-getting-started-with-airtable-kanban-views
[grid]: https://support.airtable.com/articles/7905594155-airtable-grid-view
[share]: https://support.airtable.com/articles/4130354023-using-the-view-share-menu-in-airtable
[sort]: https://support.airtable.com/articles/8716174546-sorting-records-in-airtable-views
[summary]: https://support.airtable.com/articles/7344081006-using-the-summary-bar-in-airtable-views
