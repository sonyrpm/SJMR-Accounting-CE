-- Additive. Active adjustment numbers stay unique. Deleted rows keep their reference for audit.
alter table settings add column if not exists adj_reclaim text not null default '';
alter table inventory_adjustments add column if not exists alloc_seq integer;
drop index if exists inventory_adjustments_ref_uidx;
create unique index if not exists inventory_adjustments_active_ref_uidx on inventory_adjustments (reference_no) where status <> 'DELETED';

alter table receipt_allocations add column if not exists paid_effect double precision;
update receipt_allocations set paid_effect = amount where paid_effect is null;
alter table vendor_payment_allocations add column if not exists paid_effect double precision;
update vendor_payment_allocations set paid_effect = amount where paid_effect is null;
