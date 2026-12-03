import type { DriverDefinition } from '../types.ts'
import { zte } from './zte/index.ts'

/** Every supported brand, keyed by the id the `driver` setting takes. */
export const DRIVERS: Record<string, DriverDefinition> = { [zte.id]: zte }
