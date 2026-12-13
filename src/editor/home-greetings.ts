/**
 * The line under the app's name on the home screen: one of a small
 * set of greetings, picked afresh each time the home screen appears.
 * The original instruction is one of them.
 */

export const HOME_GREETINGS: readonly string[] = [
  'Welcome back.',
  'Hello. What are we working on?',
  'Good to see you.',
  'Ready when you are.',
  "Let's cut some cards.",
  'Open a document to start, or pick up where you left off.',
  'Hello again.',
  'Nice to see you.',
  'Welcome in.',
  "Glad you're here.",
  'Good to have you back.',
  'Hi there. Where to?',
  "What's the plan?",
  'What are we cutting today?',
  "Let's get to work.",
  "Let's write something.",
];

/** A greeting other than `previous`, so going back to the home screen
 *  shows a different one. `random` returns a number in [0, 1). */
export function pickHomeGreeting(
  previous: string | null = null,
  random: () => number = Math.random,
  greetings: readonly string[] = HOME_GREETINGS,
): string {
  const pool = greetings.length > 1 ? greetings.filter((g) => g !== previous) : greetings;
  const i = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[Math.max(0, i)] ?? '';
}
