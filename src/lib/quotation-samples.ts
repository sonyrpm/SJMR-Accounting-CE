import { quotationDetails, type QuotationDetails } from "./quotation.ts";

export type QuotationSample = { id: string; label: string; description: string; specification: string; details: Partial<QuotationDetails>; terms: string };
export function quotationSamples(): QuotationSample[] {
  return [
    ["supply", "Equipment supply", "Supply of equipment", "Make / model:\nCapacity / rating:\nMaterials and accessories included:", "Supply of the equipment and accessories described below."],
    ["installation", "Supply & installation", "Supply and installation", "Equipment / model:\nInstallation location:\nTesting and commissioning:", "Supply, installation, testing and commissioning of the items specified below."],
    ["pump", "Pump system", "Transfer pump system", "Pump make / model:\nDuty flow and head:\nMotor power / supply:\nControls, valves and installation:", "Supply and installation of the proposed transfer pump system, including the accessories expressly listed."],
    ["service", "Service & maintenance", "Service and maintenance", "Equipment / asset:\nService tasks:\nParts and consumables included:", "Inspection, service and testing of the equipment identified in this quotation."],
  ].map(([id,label,description,specification,scopeNotes]) => ({ id,label,description,specification,details:{ subject: description, introduction: "Thank you for your enquiry. We are pleased to submit our quotation for your consideration.", scopeNotes, deliveryTerms: "Schedule to be agreed on order confirmation.", warrantyTerms: "As agreed in the accepted quotation and applicable manufacturer's terms.", exclusions: "Work and materials not expressly included in the scope above.", additionalTerms: "Any change to scope or specification requires written agreement." }, terms: "Payment schedule to be agreed on order confirmation." }));
}
export function sampleQuotationDetails(current: unknown, sample: QuotationSample): QuotationDetails {
  return { ...quotationDetails(current), ...sample.details };
}
