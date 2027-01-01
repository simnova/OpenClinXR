import { configure, type Actor, type Cast } from "@serenity-js/core";

/** The five people in the feature files. A step that names anyone else fails. */
const PEOPLE = ["Casey", "Avery", "Morgan", "Lee", "Fran"];

/** Abilities are given here when the first step needs them. */
class GoldenPathCast implements Cast {
  prepare(actor: Actor): Actor {
    if (!PEOPLE.includes(actor.name)) throw new Error(`${actor.name} is not in the golden path's cast: ${PEOPLE.join(", ")}`);
    return actor;
  }
}

configure({ actors: new GoldenPathCast() });
