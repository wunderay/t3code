import { LOADING_BAR_CLASS } from "../LoadingGhosts";

/** A prompt and its answer, twice: the shape of a timeline whose messages are on their way. */
export function ThreadMessageBars() {
  return ["w-2/5", "w-1/3"].map((prompt) => (
    <div key={prompt} className="chat-content-lane space-y-3 pt-8">
      <div className="flex justify-end pb-3">
        <div className={`h-10 rounded-2xl bg-skeleton ${prompt}`} />
      </div>
      <div className={`h-3 w-11/12 ${LOADING_BAR_CLASS}`} />
      <div className={`h-3 w-full ${LOADING_BAR_CLASS}`} />
      <div className={`h-3 w-3/5 ${LOADING_BAR_CLASS}`} />
    </div>
  ));
}
