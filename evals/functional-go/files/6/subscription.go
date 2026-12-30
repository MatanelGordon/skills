package billing

import (
	"errors"
	"time"
)

type Subscription struct {
	ID          string
	Status      string // "active", "cancelled" or "past_due"
	RenewsAt    time.Time
	CancelledAt *time.Time // set only when Status == "cancelled"
	PastDueBy   int        // days; set only when Status == "past_due"
}

// Renew moves the renewal date one month on. The API layer shows err.Error() to the customer.
func (s *Subscription) Renew() error {
	if s.Status == "cancelled" {
		return errors.New("subscription is cancelled")
	}
	if s.Status == "past_due" && s.PastDueBy > 30 {
		return errors.New("too far past due")
	}
	s.RenewsAt = time.Now().AddDate(0, 1, 0)
	s.Status = "active"
	s.PastDueBy = 0
	return nil
}

func IsCancelledErr(err error) bool {
	return err != nil && err.Error() == "subscription is cancelled"
}
