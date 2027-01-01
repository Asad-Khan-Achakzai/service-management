/**
 * Import every mongoose model so index bootstrap can see the full schema set.
 * Route modules also register models, but migrations must not depend on Express.
 */
import '../audit/audit.model';
import '../counters/counter.model';
import '../files/attachment.model';
import '../idempotency/idempotency.model';
import '../outbox/outbox.model';
import '../queue/work-queue.model';
import '../../modules/access/models';
import '../../modules/notifications/models';
import '../../modules/notifications/push.models';
import '../../modules/offers/offer-alert.model';
import '../../modules/ops/attendance-migrate';
import '../../modules/ops/models';
