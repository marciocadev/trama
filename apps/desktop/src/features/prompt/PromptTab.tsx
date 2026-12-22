import { Mark } from "../../ui/Mark.tsx";
import { ProjectNotice } from "./ProjectNotice.tsx";
import { PromptBox } from "./PromptBox.tsx";

export function PromptTab() {
  return (
    <div className="absolute inset-0 overflow-y-auto">
      {/* The box starts at 40% of the page, and the two bars above take 100 px of it. */}
      <div className="absolute inset-x-0 top-[calc(40%-60px)] flex flex-col items-center px-6 pb-6">
        <Mark rooted className="absolute -top-[85px] h-[108px] w-[115px]" />
        <PromptBox />
        <ProjectNotice />
      </div>
    </div>
  );
}
