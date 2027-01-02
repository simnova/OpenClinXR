import { Question } from "@serenity-js/core";
import { CallTheApi } from "../support/cast.js";

export const learnerAccess = (id: string) =>
  Question.about("the learner response for the submitted case", async (actor) => {
    const response = await CallTheApi.as(actor).request(`/scenarios/${id}`, { method: "GET" });
    return { status: response.status, body: await response.json() };
  });
