import * as Schema from "effect/Schema";
import { localFolderOf } from "../../src/domain/local-source.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { isAddress } from "../../src/repositories/title.ts";

const acceptedName = Schema.is(repositoriesService.create.input);

/** The same choice Add sends: clone an address or folder, otherwise create
 * a name accepted by the service's own schema. */
export function additionOf(text: string) {
  const entry = text.trim();
  const cloning = isAddress(entry);
  const refused = entry !== "" && !cloning && !acceptedName({ title: entry });
  const hint =
    entry === ""
      ? "Enter a Git address, choose a folder, or name a new repository."
      : refused
        ? "That repository name is too long. Choose a shorter name."
        : !cloning
          ? "Create a new, empty repository in Code."
          : localFolderOf(entry) !== null
            ? "Clone its repository into Code. Your folder stays as it is. Push sends commits back to it."
            : "Clone this address into Code's own copy.";
  return { entry, cloning, refused, hint };
}
