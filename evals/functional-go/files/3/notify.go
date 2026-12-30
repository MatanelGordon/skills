package notify

import "fmt"

type Notification struct {
	Kind    string // "email", "sms" or "push"
	To      string // email address or phone number
	Subject string // email only
	Body    string
	Token   string // push only
}

func Render(n Notification) string {
	switch n.Kind {
	case "email":
		return fmt.Sprintf("To: %s\nSubject: %s\n\n%s", n.To, n.Subject, n.Body)
	case "sms":
		return fmt.Sprintf("%s: %s", n.To, n.Body)
	case "push":
		return fmt.Sprintf("[%s] %s", n.Token, n.Body)
	default:
		return ""
	}
}
