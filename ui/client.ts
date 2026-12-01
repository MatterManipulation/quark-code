// Matter's client for the window Code draws in, for parts deep in a page that
// open a file in the system's app or a link: the thread page gives it.
import type { QuarkClient } from "@matter/sdk/window";
import { createContext } from "react";

export const ClientContext = createContext<QuarkClient | null>(null);
