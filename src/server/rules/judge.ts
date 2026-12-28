import type { Board } from './board.ts';
import { lookOutside, type Network } from './network.ts';
import { findProblems } from './problems.ts';
import { judgeStates, type States } from './states.ts';
import { type Watched, watch } from './watch.ts';
import type { World } from './world.ts';

export type Verdict = { watched: Watched[]; network: Network; states: States; board: Board };

/** Everything that follows from what is known now. The same input gives the same answer. */
export function judge(world: World): Verdict {
  const watched = watch(world);
  const network = lookOutside(world, watched);
  const states = judgeStates(world, watched, network);
  return { watched, network, states, board: findProblems(world, watched, network, states) };
}
