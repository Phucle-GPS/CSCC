;;; Đọc toàn bộ Model của bản vẽ đang mở ra tệp văn bản cho boc_tach.py. Chỉ đọc, không sửa bản vẽ.
;;; Mỗi dòng: mã loại dòng, rồi các ô cách nhau bằng TAB. Chuỗi được mã hoá kiểu JSON (\uXXXX).
;;; Cần mcp_dispatch.lsp (mcp-escape-string) đã nạp trong bản vẽ.
(vl-load-com)

(defun cscc:try (fn args / r)
  (setq r (vl-catch-all-apply fn args))
  (if (vl-catch-all-error-p r) nil r))

(defun cscc:num (x) (if x (rtos x 2 6) ""))

(defun cscc:str (s) (mcp-escape-string (if s s "")))

(defun cscc:xy (p) (list (cscc:num (car p)) (cscc:num (cadr p))))

(defun cscc:row (fp cells / line)
  (setq line (car cells))
  (foreach c (cdr cells) (setq line (strcat line "\t" c)))
  (write-line line fp))

(defun cscc:length (e)
  (vlax-curve-getDistAtParam e (vlax-curve-getEndParam e)))

(defun cscc:entity (fp e / d obj kind name len area p1 p2 n tail)
  (setq d (entget e) kind (cdr (assoc 0 d)) n 1)
  (cond
    ((= kind "INSERT")
     (setq obj (vlax-ename->vla-object e)
           name (cscc:try 'vla-get-EffectiveName (list obj))
           p1 (cscc:try 'vlax-get (list obj 'InsertionPoint))
           n (* (max 1 (if (assoc 70 d) (cdr (assoc 70 d)) 1))
                (max 1 (if (assoc 71 d) (cdr (assoc 71 d)) 1))))
     (if (not name) (setq name (cdr (assoc 2 d))))
     (if (vlax-property-available-p obj 'Path) (setq kind "XREF"))
     (if (= 1 (cdr (assoc 66 d)))
       (foreach a (cscc:try 'vlax-invoke (list obj 'GetAttributes))
         (setq tail (append tail (list (cscc:str (vla-get-TagString a))
                                       (cscc:str (vla-get-TextString a))))))))
    ((member kind '("LINE" "LWPOLYLINE" "POLYLINE" "ARC" "CIRCLE" "ELLIPSE" "SPLINE"))
     (setq len (cscc:try 'cscc:length (list e))
           p1 (cscc:try 'vlax-curve-getStartPoint (list e))
           p2 (cscc:try 'vlax-curve-getEndPoint (list e)))
     (if (cscc:try 'vlax-curve-isClosed (list e))
       (setq area (cscc:try 'vla-get-Area (list (vlax-ename->vla-object e))))))
    ((= kind "HATCH")
     (setq area (cscc:try 'vla-get-Area (list (vlax-ename->vla-object e))))))
  (cscc:row fp
    (append (list "E" (cdr (assoc 5 d)) kind (cscc:str (cdr (assoc 8 d))) (cscc:str name)
                  (itoa n) (cscc:num len) (cscc:num area))
            (cscc:xy p1) (cscc:xy p2) tail)))

(defun cscc-boc-tach (path / fp ss i total item sub count)
  (setq fp (open path "w"))
  (cscc:row fp (append (list "U" (itoa (getvar "INSUNITS")))
                       (cscc:xy (getvar "EXTMIN")) (cscc:xy (getvar "EXTMAX"))))
  (setq item (tblnext "LAYER" T))
  (while item
    (cscc:row fp (list "L" (cscc:str (cdr (assoc 2 item))) (itoa (cdr (assoc 70 item)))
                       (itoa (cdr (assoc 62 item)))))
    (setq item (tblnext "LAYER")))
  (setq item (tblnext "BLOCK" T))
  (while item
    (setq sub (cdr (assoc -2 item)) count 0)
    (while sub
      (if (= "INSERT" (cdr (assoc 0 (entget sub)))) (setq count (1+ count)))
      (setq sub (entnext sub)))
    (if (> count 0) (cscc:row fp (list "N" (cscc:str (cdr (assoc 2 item))) (itoa count))))
    (setq item (tblnext "BLOCK")))
  (setq ss (ssget "_X" '((410 . "Model"))) i 0 total (if ss (sslength ss) 0))
  (while (< i total)
    (cscc:entity fp (ssname ss i))
    (setq i (1+ i)))
  (cscc:row fp (list "END" (itoa total)))
  (close fp)
  total)
