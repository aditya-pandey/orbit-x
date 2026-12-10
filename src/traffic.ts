// One definition of "test traffic", shared by every API that counts people
// or events, so the console's numbers agree from page to page.
// Test traffic = smoke.test events and TEST-* / PF-9xxx member numbers.
// The same rule is used by the data view (analytics_events) and by segments.

// True for a test event. Needs `e` (events) and `p` (event_people).
export const EVENT_IS_TEST = `(e.type = 'smoke.test' OR COALESCE(p.member_number LIKE 'TEST-%' OR p.member_number LIKE 'PF-9%', false))`;

// True for a test profile: a TEST-* / PF-9xxx member, or someone with no real events
// at all. Needs `pr` (profiles).
export const PROFILE_IS_TEST = `
  (COALESCE(pr.member_number LIKE 'TEST-%' OR pr.member_number LIKE 'PF-9%', false)
   OR NOT EXISTS (SELECT 1 FROM analytics_events a
                  WHERE a.person_id = pr.person_id AND NOT a.is_test))`;

// ?traffic=real (the default) or ?traffic=test. null means "not allowed".
export function wantsTest(traffic: unknown): boolean | null {
  if (traffic === undefined || traffic === "real") return false;
  return traffic === "test" ? true : null;
}
