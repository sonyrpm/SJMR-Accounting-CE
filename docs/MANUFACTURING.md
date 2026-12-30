# Manufacturing — first release (Fix 333)

## Scope

Inventory → Manufacturing implements the plan's first delivery: item linking and material-cost assembly. Physical machines remain goods. Real installation, cleaning and repair services remain service items.

Assembly is a selectable item type in Inventory. Internally it is inventory with an additive `is_assembly` marker, preserving existing stock, tax, unit and invoicing behaviour. No used item is automatically reclassified, no components are inferred from a photograph, and no opening stock is invented.

Manufacturing starts disabled in every company. The administrator can enable it from Settings or Inventory → Manufacturing → Settings. Its entitlement remains Inventory; no security mechanism is changed. Manufacturing has its own Users permission row plus separate approval, posting and unbuild/reversal ticks, initially Administrator only. Manufacturing access includes material cost visibility.

## Getting started

1. Add the finished machine under Inventory, choose **Assembly**, base unit SET and the correct goods tax classification. Use zero opening quantity for a new machine yet to be built. Register genuine existing opening stock only through the normal approved opening-stock procedure.
2. Enable Manufacturing as the administrator.
3. Open Bills of materials. Select the Assembly item, name the BOM, and add actual component items and quantities **per one machine in each component's base stock unit**.
4. Save as Draft or approve with the appropriate permission. Later edits create a new version. Draft versions may be approved; approved versions may be retired. Saved production snapshots do not change.
5. Open Build/Unbuild, select an approved BOM, enter a whole machine quantity, date, supervisor and reference. Check availability and estimated material cost.
6. Save Draft to keep the form without financial entries. Post Build only when the components are available and their carrying cost is established.
7. The completed machine is now ordinary saleable goods stock. A quotation can use this item; its menu also offers Prepare assembly build to create an unsaved manufacturing draft with source references. A unique matching approved BOM is proposed, never posted automatically.
8. Convert the quotation to proforma and tax invoice through the normal workflow.

## Conversion improvements

- The first proforma line's Extra description contains the source quotation number and original quotation date. Existing technical descriptions remain.
- Both quotation conversion paths—the entry form and direct server action—carry the reference. Proforma-to-invoice retains it.
- A missing item on an e-invoiced source conversion shows a Link source lines panel. Select an existing item or open the authorized new-item form, then refresh the list.
- Linking retains agreed quantity, unit price, tax choice, inclusive/exclusive treatment and technical text. Incompatible unit mappings are refused for review.
- Item registration does not receive finished stock or bypass the existing invoice/e-invoicing/stock checks.
- Quotations still save with one described item; catalog links are not made mandatory for quotation drafts.

## Build and cost

The initial BOM is one level, has one finished output and supports 1–200 unique ordinary-stock components. Nested assemblies are not consumed in this release. Each saved version retains its component units. If an item changes unit/type or becomes inactive, posting requires review.

Posting rechecks stock and locks item rows in a consistent order. A company settings-row lock serializes manufacturing numbering and competing builds. The component issue and finished receipt use the company's existing FIFO or moving-average authority and are committed with the balanced journal and audit record. Repeated request identities return the same posting; changed payloads or stale draft versions are refused.

The finished receipt cost equals actual material consumption. The journal debits and credits the existing inventory control account for the component-to-finished transfer; total inventory value does not increase simply because the item was assembled. No tax, revenue, receivable or cash entry is created by a build.

Builds need established positive total material cost; shortages and negative finished-stock positions are refused. Backdated production before later-dated involved stock activity is refused. Closed financial periods remain blocked.

The availability preview does not reserve stock. Estimated component cost is clearly distinguished from committed cost. Labour, outsourced work and overhead are excluded from this release's manufacturing cost and margin calculations.

## Unbuild and reversal

**Unbuild** is a new physical dismantling document:

- Choose a posted source build and enter the quantity available to dismantle, within the source build's remaining quantity.
- The machine must be physically available in finished stock. A sold machine must first be received back through the normal return procedure.
- Record each component's actual recovered quantity; missing/damaged components are not recreated.
- Recoverable component cost plus loss equals the finished stock's actual issued carrying value. The source build provides allocation proportions; pooled valuation is respected.
- Select an active expense account for unrecovered value and enter a reason.
- A retired source BOM can still support an existing build's physical unbuild.

**Reverse** corrects an erroneous operation, retaining its header, snapshot, reason and linked accounting reversal. It is refused when dependent unbuilds or later component/finished-stock activity/value adjustments exist. Reverse later dependencies first. This uses the existing stock-reversal mechanism; production history remains in the register. A physical unbuild is not a deletion or a customer credit note.

## Register, reports and storage

The Production register shows draft, posted and reversed operations, material cost, recovered cost, loss and references. Opening a posted document shows its saved component names, units, quantities and costs. Print/PDF uses the existing report preview; the register exports to Excel. The UI register is limited to the latest 500 operations; full records remain in company storage and backups.

Additive migration `0107_manufacturing.sql` and startup/old-books schema support create four tables: BOM headers/lines and operation headers/lines. Tables are classified for transaction clearing and included in both company backup/restore paths, in dependency order. BOM and operation component references protect referenced item records. No existing books are rewritten to create manufacturing history.

## Accounting impact

1. Drafts, previews and BOM changes create no stock or journal posting.
2. A build transfers actual component carrying value into finished stock; inventory control remains balanced.
3. An unbuild transfers finished carrying value into recovered components and an explicit loss expense where necessary.
4. Sales, returns, tax and COGS continue through the existing authorities; no parallel posting or tax engine is introduced.
5. Existing documents, company registries, the Hi-Sec PIN, print calibration and posted history are not migrated or overwritten.

## Validation and limits

Tests exercise actual books actions and temporary company databases for both stock methods, shortages/rollback, request retry, concurrency, closed periods, staff restrictions, unbuild loss, dependent reversal, backup/restore and quotation/proforma/invoice reference and COGS behaviour. Focused existing stock, journal, VAT, unit, permission, manifest and accounting tests are also used. Browser review runs the actual new screen against real temporary-books actions, including posting and BOM approval, at desktop and mobile sizes.

This is not a completed Windows installer, native PostgreSQL acceptance or physical-printer test. The full suite is not claimed; the owner requested relevant/basic checks. Exact results and publication are recorded in PSQL-PROGRESS after the ACC commit.

## Later phases, not implemented here

- WIP, partial completion, source-linked labour/outsourcing/overhead capitalization and late cost settlement.
- Serial-specific valuation/warranty, reservations, purchase suggestions, multi-level BOMs and approved substitutes.
- Automatic BOM interpretation from RO text/pictures or engineering certification. Approved component quantities remain the user's responsibility.
- A new advance/staged-invoice accounting policy or changed delivery-versus-invoice stock timing.
- Application-code port to PSQL. The progress repository records this ACC work; it does not synchronize application code.
