import { Question } from "@serenity-js/core";
import { CallTheApi } from "../support/cast.js";

/** What a learner gets from the case's learner address and from the address the admin site uses. */
export const learnerAccess = (id: string) =>
  Question.about("the learner responses for the submitted case", async (actor) => {
    const open = async (path: string) => {
      const response = await CallTheApi.as(actor).request(path);
      return { status: response.status, body: await response.json() };
    };
    return { learnerAddress: await open(`/scenarios/${id}`), adminAddress: await open(`/admin/authored-scenarios/${id}`) };
  });
