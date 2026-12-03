import type { DriverDefinition } from '../types.ts'
import { huawei } from './huawei/index.ts'
import { openwrt } from './openwrt/index.ts'
import { tplink } from './tplink/index.ts'
import { xiaomi } from './xiaomi/index.ts'
import { zte } from './zte/index.ts'

/** Every supported brand, keyed by the id the `driver` setting takes. */
export const DRIVERS: Record<string, DriverDefinition> = { [zte.id]: zte, [tplink.id]: tplink, [xiaomi.id]: xiaomi, [huawei.id]: huawei, [openwrt.id]: openwrt }
