// Ready-made loop blueprints built around orbit Experience employee & multi-app signals.
// Only includes templates whose trigger/goal schemas exist in the active workspace.

export function buildTemplates({ schemas, segments, offers }) {
  const hasEvent = (t) => schemas.some((s) => s.type === t);
  const segBy = (...words) => segments.find((s) => words.some((w) => s.name.toLowerCase().includes(w)));
  const firstOffer = offers[0];
  const out = [];

  if (hasEvent("user.identified") && hasEvent("task.completed")) {
    out.push({
      name: "D1–D90 Onboarding",
      description: "Welcome newly signed-in users with an in-app nudge, check day-3 task completion, and follow up on push.",
      draft: {
        name: "D1–D90 Onboarding",
        description: "Guides new joiners to complete their first self-service workflow within 3 days.",
        triggerType: "event",
        triggerEventType: "user.identified",
        goalEventType: "task.completed",
        steps: [
          { kind: "message", channel: "in_app", subject: "Welcome to orbit — start with your first quick task" },
          { kind: "wait", amount: 3, unit: "days" },
          {
            kind: "branch",
            condition: { test: "did_event", eventType: "task.completed" },
            yes: [{ kind: "message", channel: "in_app", subject: "First workflow done — pin your top shortcut" }],
            no: [
              ...(firstOffer ? [{ kind: "show_offer", offerId: firstOffer.id, days: 4 }] : []),
              { kind: "message", channel: "push", subject: "Complete your setup check in 2 taps" },
            ],
          },
        ],
      },
    });
  }

  if (hasEvent("leave.applied") && hasEvent("screen.viewed")) {
    out.push({
      name: "Back-from-leave handover",
      description: "Remind returning team members about pending approvals and schedule handovers.",
      draft: {
        name: "Back-from-leave handover",
        description: "Summarizes approvals and shift roster notes when an employee returns from leave.",
        triggerType: "event",
        triggerEventType: "leave.applied",
        goalEventType: "screen.viewed",
        steps: [
          { kind: "wait", amount: 1, unit: "days" },
          { kind: "message", channel: "in_app", subject: "Checklist ready: pending approvals & team handover" },
        ],
      },
    });
  }

  if (hasEvent("task.abandoned") && hasEvent("task.completed")) {
    out.push({
      name: "Friction recovery",
      description: "Follow up after a drop-off and ask whether the streamlined workflow helped.",
      draft: {
        name: "Friction recovery",
        description: "Detects workflow drop-offs and guides employees back with a guided micro-pulse.",
        triggerType: "event",
        triggerEventType: "task.abandoned",
        goalEventType: "task.completed",
        steps: [
          { kind: "wait", amount: 15, unit: "minutes" },
          { kind: "check", test: "did_event", eventType: "task.completed", expect: false },
          { kind: "message", channel: "in_app", subject: "Need a faster path to finish your task?" },
          { kind: "wait", amount: 2, unit: "hours" },
          { kind: "message", channel: "push", subject: "Resume your saved draft where you left off" },
        ],
      },
    });
  }

  const portalSeg = segBy("kiosk", "neev", "legacy", "multi", "active");
  if (portalSeg && hasEvent("task.completed")) {
    out.push({
      name: "Cross-app adoption",
      description: "Invite colleagues using legacy portals or kiosks into the unified mobile flow.",
      draft: {
        name: "Cross-app orbit adoption",
        description: "Encourages cross-app users in Cohort rules to adopt unified orbit approvals.",
        triggerType: "audience",
        entrySegmentId: portalSeg.id,
        goalEventType: "task.completed",
        steps: [
          { kind: "message", channel: "in_app", subject: "Approve NEEV & leave requests in one orbit inbox" },
          ...(firstOffer ? [{ kind: "show_offer", offerId: firstOffer.id, days: 7 }] : []),
        ],
      },
    });
  }

  if (hasEvent("screen.viewed") && hasEvent("task.completed")) {
    out.push({
      name: "A/B nudge split",
      description: "50/50 random split testing whether a guided nudge lifts workflow completion.",
      draft: {
        name: "A/B Nudge Lift Test",
        description: "Compares treatment message against silent control for task completion.",
        triggerType: "event",
        triggerEventType: "screen.viewed",
        goalEventType: "task.completed",
        steps: [
          {
            kind: "branch",
            condition: { test: "random", percent: 50 },
            yes: [
              ...(firstOffer ? [{ kind: "show_offer", offerId: firstOffer.id, days: 5 }] : []),
              { kind: "message", channel: "in_app", subject: "Quick tip: batch-approve requests with swipe" },
            ],
            no: [{ kind: "wait", amount: 1, unit: "days" }],
          },
        ],
      },
    });
  }

  return out;
}
