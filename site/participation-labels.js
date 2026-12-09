import { bidParticipation } from "./bid-participation.js";

export function participationLabels(notice, result = bidParticipation(notice)) {
  const labels = document.createElement("span");
  labels.className = "participation-labels";
  const contract = document.createElement("span");
  contract.className = "requirement-badge";
  contract.textContent = result.method;
  const participation = document.createElement("span");
  participation.className = "requirement-badge";
  participation.dataset.status = result.status === "restricted" ? "failed" : result.status === "unknown" ? "partial" : "processed";
  participation.textContent = result.label;
  participation.title = result.reason;
  labels.append(contract, participation);
  return labels;
}
