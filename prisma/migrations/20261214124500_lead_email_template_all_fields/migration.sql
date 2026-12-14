-- Update Lead email notification templates to include all Lead Management fields
UPDATE notification_templates
SET
  body_template = E'Hello,\n\nA new freight lead matching your coverage territory has been registered:\n\nCustomer: {{customerName}}\nContact: {{contactPerson}} ({{contactEmail}} / {{contactPhone}})\nRoute: {{origin}} -> {{destination}}\nMatching Territory: {{matchingTerritory}}\nMode: {{mode}}\nIncoterms: {{incoterm}}\nCargo: {{cargoDescription}}\nCommodity: {{commodityDescription}}\nWeight: {{weight}}\nPackages: {{packageCount}}\nPackage Dimensions: {{packageDimensions}}\nNotes: {{notes}}\n\nLead ID: {{leadId}}\n\nRegards,\nApex Global Freight ERP',
  updated_at = NOW()
WHERE event_type = 'LEAD_AGENT_NOTIFICATION'
  AND channel = 'EMAIL'
  AND is_active = true;

UPDATE notification_templates
SET
  body_template = E'Hello,\n\nA new freight lead was registered with no matching agent coverage:\n\nCustomer: {{customerName}}\nContact: {{contactPerson}} ({{contactEmail}} / {{contactPhone}})\nRoute: {{origin}} -> {{destination}}\nMatching Territory: {{matchingTerritory}}\nMode: {{mode}}\nIncoterms: {{incoterm}}\nCargo: {{cargoDescription}}\nCommodity: {{commodityDescription}}\nWeight: {{weight}}\nPackages: {{packageCount}}\nPackage Dimensions: {{packageDimensions}}\nNotes: {{notes}}\n\nLead ID: {{leadId}}\n\nRegards,\nApex Global Freight ERP',
  updated_at = NOW()
WHERE event_type = 'LEAD_NO_AGENT_MATCH_ALERT'
  AND channel = 'EMAIL'
  AND is_active = true;
