package checkout

type LineItem struct {
	SKU        string
	PriceCents int64
	Qty        int
}

type Cart struct {
	CustomerID string
	Items      []LineItem
}

func (c *Cart) ApplyCoupon(percentOff int64) *Cart {
	for i := range c.Items {
		c.Items[i].PriceCents = c.Items[i].PriceCents * (100 - percentOff) / 100
	}
	return c
}

func (c *Cart) AddItem(it LineItem) {
	c.Items = append(c.Items, it)
}

func (c *Cart) TotalCents() int64 {
	var total int64
	for _, it := range c.Items {
		total += it.PriceCents * int64(it.Qty)
	}
	return total
}

// PreviewWithCoupon shows the customer what they would pay with a coupon.
func PreviewWithCoupon(c *Cart, percentOff int64) int64 {
	return c.ApplyCoupon(percentOff).TotalCents()
}
