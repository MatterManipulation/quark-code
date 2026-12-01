/** Encodes a value as Matter's stored-state file envelope (`{ version, data }`). */
export const storedJson = (data: unknown, version = 1): string => JSON.stringify({ version, data });
