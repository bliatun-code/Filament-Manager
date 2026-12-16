export type IntegratedAms = Readonly<{ name: string; slots: number; unit_id: number; tray_base: number }>;
export function integratedAmsForUnit(unitId: number): IntegratedAms | null;
export function isIntegratedAmsUnit(rack: IntegratedAms | null, amsId: string): boolean;
export function integratedAmsForModel(model: string): IntegratedAms | null;
