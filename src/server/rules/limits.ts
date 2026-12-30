import { DAY, HOUR, MINUTE, SECOND } from './time.ts';

export const TIME_BETWEEN_ROUNDS = 15 * SECOND;

/** Without a round for this long, pulse was away. A deploy of pulse mostly stays under it. */
export const AWAY_AFTER = MINUTE;
/** How long senders get to catch up, after a time in which their facts could not come in. */
export const CATCH_UP = 10 * MINUTE;
/** After a gap of this long, a fact can be missing for good: some senders stop trying. */
export const LONG_GAP = HOUR;
/** What comes once a day comes within this, also when one night takes longer than another. */
export const A_DAY_AND_A_BIT = 26 * HOUR;

/** A clock that differs more is wrong. */
export const LARGEST_CLOCK_ERROR = MINUTE;

/** Each site is checked this often, and a check after this long is one that did not come. */
export const TIME_BETWEEN_CHECKS = MINUTE;
export const NEXT_CHECK_WITHIN = 3 * MINUTE;
/** How long a site gets to answer. */
export const PATIENCE_WITH_SITES = 10 * SECOND;
/** A certificate that is still the same is told again after this long. */
export const CERTIFICATE_AGAIN = DAY;

/** How many checks in a row fail before a site is down. There is one every minute. */
export const CHECKS_UNTIL_DOWN = 3;
export const TIME_UNTIL_DOWN = (CHECKS_UNTIL_DOWN - 1) * MINUTE;
/** After this long without a report, a server may be about to fall silent. */
export const DOUBTFUL_AFTER = 2 * MINUTE;
/** How long a problem waits at most for the one that it may be a part of. */
export const LONGEST_WAIT = 5 * MINUTE;
/** What comes back does so in parts: the deployer of a server before its sites. */
export const SETTLE = 3 * MINUTE;
/** A failed deploy explains a site that went down with it, and not one of days later. */
export const SAME_MOMENT = 5 * MINUTE;

/** A problem that comes back within this time first uses its old message again. */
export const COMES_BACK_WITHIN = HOUR;
/** And when it is still open after this long, a new message takes the place of that. */
export const TOLD_AGAIN_AFTER = 10 * MINUTE;

/** For this long after its hour began, a message that waited for that hour is news. */
export const JUST_NOW = 10 * MINUTE;
/** From 21 to 9 h, and an hour more when the clocks go back. */
export const LONGEST_NIGHT = 13 * HOUR + JUST_NOW;

/** A message that waits this long at Discord is told by the deployer on `vyoh`. */
export const WAITS_TOO_LONG = 15 * MINUTE;
/** The check outside gives this three times before it sends its mail. */
export const TIME_BETWEEN_PINGS = 5 * MINUTE;
/** How long it may refuse them until that is a problem. */
export const REFUSED_FOR = HOUR;

/** Every so often pulse looks whether the collectors send their numbers. */
export const TIME_BETWEEN_LOOKS = 5 * MINUTE;
/** A collector sends every minute. With nothing newer than this, it is silent. */
export const NUMBERS_TOO_OLD = 15 * MINUTE;

/** How long the state shows a problem that was over before its message could leave. */
export const MISSED_FOR = 7 * DAY;

/** How far back the history of the sites goes, and how many outages of one site it has. */
export const HISTORY = 90 * DAY;
export const MOST_OUTAGES = 300;

/** How long facts and closed problems stay. */
export const KEPT_FOR = 180 * DAY;

/** As `df -h` counts it. */
export const GB = 1024 ** 3;
